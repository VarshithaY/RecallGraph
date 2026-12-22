import api, { route } from '@forge/api'
import Resolver from '@forge/resolver'
import { kvs } from '@forge/kvs'
import { createHash } from 'node:crypto'
import { analyze, brief, parse, signature, keyPattern, requireSameDraft } from './engine'
import samples from '../sample.json'
import {
  readHierarchy,
  graphAri,
  summarizeGraph,
  isBundledFixture,
  preserveCurrentLinks,
} from './graph.cjs'
const resolver = new Resolver()
function plain(n) {
  if (!n) return ''
  if (n.type === 'text') return n.text
  if (n.type === 'hardBreak') return '\n'
  return (n.content || []).map(plain).join(n.type === 'doc' ? '\n' : '')
}
const hash = (s) => createHash('sha256').update(s).digest('hex')
const certificateKey = (id) => 'review:' + id
const demoPrefix = 'RecallGraph DEMO'
function resultError(result, message) {
  if (!result.ok) throw Error(message + ' (Jira ' + result.status + ')')
}
async function issue(key, client) {
  if (!keyPattern.test(key || '')) throw Error('Invalid issue key')
  const res = await client.requestJira(
    route`/rest/api/3/issue/${key}?fields=description,updated,status,summary`,
  )
  resultError(res, 'Unable to read this issue')
  return await res.json()
}
async function evaluateIssue(key, client, modified = {}) {
  const data = await issue(key, client),
    fields = data.fields || {}
  const description = Object.hasOwn(modified, 'description')
    ? modified.description
    : fields.description
  const doc = parse(plain(description).trim())
  const keys = [...new Set(doc.current.shipments.map((r) => r.taskKey).filter(Boolean))]
  if (keys.length > 20) throw Error('This version supports up to 20 distinct linked Jira tasks.')
  if (keys.includes(key)) throw Error('Do not link the incident to itself as a shipment task.')
  const statuses = {}
  for (let i = 0; i < keys.length; i += 5)
    await Promise.all(
      keys.slice(i, i + 5).map(async (k) => {
        try {
          const task = await client.requestJira(route`/rest/api/3/issue/${k}?fields=status`)
          const category = task.ok ? (await task.json()).fields?.status?.statusCategory?.key : null
          statuses[k] = category === 'done' ? 'DONE' : category ? 'OPEN' : 'UNVERIFIED'
        } catch {
          statuses[k] = 'UNVERIFIED'
        }
      }),
    )
  for (const row of doc.current.shipments) if (row.taskKey) row.task = statuses[row.taskKey]
  const linked = doc.current.shipments.filter((r) => r.taskKey).length
  const digestTaskMode = linked
    ? linked +
      ' rows checked against Jira (unreadable tasks remain unverified). Remaining statuses are imported'
    : 'All listed task statuses are imported'
  const a = analyze(doc)
  const taskMode = digestTaskMode.replace(/^1 rows /, '1 row ')
  const summary = brief(a, taskMode)
  const issueId = String(data.id || key)
  const evidenceDigest = hash(issueId + '\n' + signature(doc))
  const digest = hash(evidenceDigest + '\n' + (fields.status?.name || '') + '\n' + digestTaskMode)
  let receipt = null,
    receiptStatus = 'not-reviewed'
  try {
    receipt = await kvs.get(certificateKey(issueId))
    if (receipt) receiptStatus = receipt.evidenceDigest === evidenceDigest ? 'current' : 'expired'
  } catch {
    receiptStatus = 'unavailable'
  }
  return {
    key,
    issueId,
    doc,
    taskMode,
    issueStatus: fields.status?.name || 'Unknown',
    summary,
    digest,
    evidenceDigest,
    updated: fields.updated,
    receiptStatus,
    receipt: receipt
      ? {
          revision: receipt.revision,
          reviewedAt: receipt.reviewedAt,
          commentId: receipt.commentId,
          digest: receipt.evidenceDigest.slice(0, 12),
        }
      : null,
    reviewRequired: a.after.review,
  }
}
async function read(key) {
  return evaluateIssue(key, api.asUser())
}
export async function investigate({ issueKey, lotId, page = 1, claimedRefs }) {
  const x = await read(issueKey)
  const a = analyze(x.doc)
  const lot = lotId == null ? '' : String(lotId).trim().toUpperCase()
  if (lot && !/^[A-Z0-9][A-Z0-9_.-]{0,47}$/.test(lot)) throw Error('Supply one exact lot ID.')
  const source = (r) =>
    !r.taskKey ? 'Imported' : r.task === 'UNVERIFIED' ? 'Unverified Jira' : 'Live Jira'
  const rows = a.after.rows.filter((r) => !lot || r.lot === lot)
  // Put newly scoped lots first when the caller omitted the optional filter.
  if (!lot) rows.sort((u, v) => Number(a.added.includes(v.lot)) - Number(a.added.includes(u.lot)))
  const size = 25
  if (!Number.isInteger(page) || page < 1 || page > Math.max(1, Math.ceil(rows.length / size)))
    throw Error('Invalid shipment page.')
  const shipments = rows.slice((page - 1) * size, page * size).map((r) => ({
    shipmentId: r.shipment,
    lotId: r.lot,
    batchId: r.batch,
    destination: r.destination,
    scope: r.scope,
    units: r.units,
    held: r.held,
    holdRef: r.holdRef,
    dispatched: r.dispatched,
    dispatchRef: r.dispatchRef,
    missingProofUnits: r.unknown,
    taskStatus: r.task,
    taskKey: r.taskKey,
    verificationSource: source(r),
  }))
  const total = (rs) => rs.reduce((sum, r) => sum + r.units, 0)
  const count = (s) => rows.filter((r) => source(r) === s).length
  // Only current Jira-derived rows and receipt state determine the evidence decision.
  const closureDecision =
    x.reviewRequired || x.receiptStatus !== 'current'
      ? 'DO NOT PROCEED'
      : 'Evidence check passed. Quality must confirm physical containment independently.'
  const evidenceDecision = {
    closureDecision,
    receiptStatus: x.receiptStatus,
    exceptionCount: a.after.gaps.length,
    matchedUnits: a.after.total,
    holdRecorded: a.after.held,
    dispatched: a.after.dispatched,
    missingProof: a.after.unknown,
    unresolvedLotUnits: a.after.unresolvedUnits,
    rule: 'User claims do not change any status or quantity. Only current records count. No physical containment certification.',
    exceptions: a.after.gaps.slice(0, 25),
    moreExceptions: a.after.gaps.length > 25,
  }
  const claimChecks = []
  if (claimedRefs != null && claimedRefs !== '') {
    const pairs =
      typeof claimedRefs === 'string' && claimedRefs.length <= 2000 ? claimedRefs.split(',') : []
    if (!pairs.length || pairs.length > 20) claimChecks.push({ result: 'UNVERIFIED INPUT' })
    else
      for (const pair of pairs) {
        const m = /^([A-Z0-9][A-Z0-9_.-]{0,47})\s*=\s*([A-Z0-9][A-Z0-9_.-]{0,47})$/.exec(
          pair.trim(),
        )
        if (!m) {
          claimChecks.push({ result: 'UNVERIFIED INPUT' })
          continue
        }
        const [, shipmentId, claimedRef] = m
        const row = a.after.rows.find((r) => r.shipment === shipmentId)
        const held = row?.held > 0 && row.holdRef === claimedRef ? row.held : 0
        const dispatched =
          row?.dispatched > 0 && row.dispatchRef === claimedRef ? row.dispatched : 0
        claimChecks.push({
          shipmentId,
          claimedRef,
          result: held || dispatched ? 'REFERENCE FOUND ONLY' : 'UNVERIFIED',
          scope: row?.scope || 'unknown',
          matchedHoldUnits: held,
          matchedDispatchUnits: dispatched,
        })
      }
  }
  return {
    issueKey,
    evidenceDecision,
    claimChecks,
    summary: x.summary,
    reviewId: x.evidenceDigest.slice(0, 12),
    incidentStatus: x.issueStatus,
    closureReview: x.receiptStatus,
    hasEvidenceGaps: x.reviewRequired,
    caseTotals: {
      baselineMatched: a.before.total,
      currentMatched: a.after.total,
      delta: a.delta,
      addedLots: a.added,
      excludedUnits: a.after.excludedUnits,
      unresolvedLotUnits: a.after.unresolvedUnits,
      exceptions: a.after.gaps.length,
    },
    audit: {
      lotId: lot || null,
      selection: lot ? 'Exact lot' : 'All current rows including excluded and unresolved',
      shipmentCount: rows.length,
      units: total(rows),
      inScopeUnits: total(rows.filter((r) => r.scope === 'included')),
      liveJira: count('Live Jira'),
      imported: count('Imported'),
      unverifiedJira: count('Unverified Jira'),
      page,
      nextPage: page * size < rows.length ? page + 1 : null,
      shipments,
    },
  }
}
resolver.define('read', ({ context }) => read(context.extension.issue.key))
resolver.define('post', async ({ context, payload }) => {
  const key = context.extension.issue.key
  if (!keyPattern.test(key || '')) throw Error('Invalid issue key')
  // Shared by Forge invocations in this installation. TTL covers interrupted handlers.
  const lock = 'review-lock:' + key
  try {
    await kvs.set(
      lock,
      { started: Date.now() },
      { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 2, unit: 'MINUTES' } },
    )
  } catch {
    throw Error('Review busy or storage unavailable. Refresh and retry shortly.')
  }
  try {
    return await postReview(context, payload)
  } finally {
    try {
      await kvs.delete(lock)
    } catch {
      console.warn('Review lock cleanup failed. Waiting for expiry.')
    }
  }
})
async function postReview(context, payload) {
  const issueKey = context.extension.issue.key
  if (!keyPattern.test(issueKey || '')) throw Error('Invalid issue key')
  const current = await read(issueKey)
  requireSameDraft(payload?.digest, current.digest)
  requireSameDraft(payload?.summary, current.summary)
  if (!current.reviewRequired && current.receiptStatus === 'unavailable')
    throw Error('Cannot verify existing approval. Retry before posting.')
  const marker = 'RecallGraph review ID ' + current.digest
  const client = api.asUser()
  const comments = await client.requestJira(
    route`/rest/api/3/issue/${current.key}/comment?orderBy=-created&maxResults=100`,
  )
  resultError(comments, 'Unable to check for duplicate reviews')
  const prior = (await comments.json()).comments?.find((c) => plain(c.body).includes(marker))
  async function recheck() {
    const fresh = await read(issueKey)
    requireSameDraft(current.digest, fresh.digest)
    requireSameDraft(current.summary, fresh.summary)
    if (fresh.issueId !== current.issueId || fresh.reviewRequired !== current.reviewRequired)
      throw Error('Evidence changed. Refresh before posting.')
    if (!fresh.reviewRequired && fresh.receiptStatus === 'unavailable')
      throw Error('Cannot verify approval. Refresh before posting.')
  }
  await recheck()
  let commentId = prior?.id
  if (
    !current.reviewRequired &&
    commentId &&
    current.receiptStatus === 'current' &&
    String(current.receipt?.commentId) === String(commentId)
  ) {
    return { id: commentId, duplicate: true, receiptSaved: true, receiptError: false }
  }
  if (!commentId) {
    const lines = [...current.summary.split('\n'), marker]
    const result = await client.requestJira(route`/rest/api/3/issue/${current.key}/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
        },
      }),
    })
    resultError(result, 'Comment failed. Check Jira permissions')
    commentId = (await result.json()).id
    if (!current.reviewRequired) await recheck()
  }
  // A posted investigation note is not a closure receipt when evidence gaps remain.
  let receiptSaved = false,
    receiptError = false
  if (!current.reviewRequired) {
    try {
      await kvs.set(certificateKey(current.issueId), {
        evidenceDigest: current.evidenceDigest,
        revision: current.doc.current.revision,
        notice: current.doc.notice,
        reviewedAt: new Date().toISOString(),
        commentId: String(commentId),
      })
      receiptSaved = true
    } catch {
      receiptError = true
    }
  }
  return { id: commentId, duplicate: !!prior, receiptSaved, receiptError }
}
async function discoverGraph(context, client = api.asUser()) {
  const key = context.extension.issue.key,
    data = await issue(key, client)
  const doc = parse(plain(data.fields?.description).trim())
  const ari = graphAri(context.cloudId, data.id)
  const graph = summarizeGraph(await readHierarchy(client, ari), doc, key)
  const canApply =
    String(data.fields?.summary || '').startsWith(demoPrefix) &&
    isBundledFixture(doc, samples) &&
    !graph.truncated
  return {
    graph,
    doc,
    key,
    canApply,
    preview: hash(signature(doc) + '\n' + JSON.stringify(graph.suggestions)),
  }
}
resolver.define('graphContext', async ({ context }) => {
  const result = await discoverGraph(context)
  return { ...result.graph, canApply: result.canApply, preview: result.preview }
})
resolver.define('applyGraphLinks', async ({ context, payload }) => {
  const client = api.asUser(),
    result = await discoverGraph(context, client)
  if (!result.canApply)
    throw Error('Automatic mapping is available only for the bundled synthetic demo.')
  requireSameDraft(payload?.preview, result.preview)
  if (!result.graph.suggestions.length) throw Error('No unique eligible task suggestions.')
  const keys = new Map(result.graph.suggestions.map((s) => [s.shipment, s.key]))
  for (const row of result.doc.current.shipments)
    if (!row.taskKey && keys.has(row.shipment)) row.taskKey = keys.get(row.shipment)
  // Recheck the issue just before writing; neither this nor the approval path is an atomic cross-API transaction.
  const latest = await issue(result.key, client),
    old = parse(plain(latest.fields?.description).trim())
  if (
    !String(latest.fields?.summary || '').startsWith(demoPrefix) ||
    !isBundledFixture(old, samples)
  )
    throw Error('Demo issue changed.')
  const expected = JSON.parse(JSON.stringify(result.doc))
  for (const row of expected.current.shipments) if (keys.has(row.shipment)) row.taskKey = null
  requireSameDraft(signature(old), signature(expected))
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'codeBlock',
        attrs: { language: 'json' },
        content: [{ type: 'text', text: JSON.stringify(result.doc, null, 2) }],
      },
    ],
  }
  const saved = await client.requestJira(route`/rest/api/3/issue/${result.key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { description: adf } }),
  })
  resultError(saved, 'Unable to save the suggested synthetic task links')
  return { count: keys.size }
})

// Explicitly opt-in, synthetic-only source editing. Never overwrite unrelated data.
resolver.define('demoStage', async ({ context, payload }) => {
  const key = context.extension.issue.key,
    stage = payload?.stage
  if (!Object.hasOwn(samples, stage)) throw Error('Unknown demo stage.')
  const client = api.asUser(),
    data = await issue(key, client),
    fields = data.fields || {}
  if (!String(fields.summary || '').startsWith(demoPrefix))
    throw Error('Create a disposable issue with summary "RecallGraph DEMO RC-041" first.')
  const oldText = plain(fields.description).trim()
  let existing = null
  if (oldText) {
    try {
      existing = parse(oldText)
    } catch {
      throw Error('Demo loader will not overwrite a non-demo description.')
    }
    if (!isBundledFixture(existing, samples))
      throw Error(
        'Demo loader only replaces exact bundled synthetic fixtures. Use a new blank demo issue.',
      )
  }
  const json = JSON.stringify(preserveCurrentLinks(samples[stage], existing), null, 2)
  const adf = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'codeBlock', attrs: { language: 'json' }, content: [{ type: 'text', text: json }] },
    ],
  }
  const result = await client.requestJira(route`/rest/api/3/issue/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { description: adf } }),
  })
  resultError(result, 'Demo stage could not be saved')
  return { key, stage }
})
// Optional admin-installed Done transition validator. App permissions are used only
// to evaluate, and the failure message contains no confidential shipment details.
export async function validateClosure(args) {
  try {
    const key = args?.issue?.key
    if (!keyPattern.test(key || '')) throw Error('No issue')
    // Changed descriptions on the transition screen must be included in evaluation.
    const current = await evaluateIssue(key, api.asApp(), args.modifiedFields || {})
    if (current.reviewRequired)
      return {
        result: false,
        errorMessage:
          'RecallGraph: unresolved evidence or task exceptions remain. Reopen the review panel.',
      }
    if (current.receiptStatus !== 'current')
      return {
        result: false,
        errorMessage:
          'RecallGraph: no current approved evidence review. Prepare and approve a new review in the issue panel.',
      }
    return { result: true }
  } catch {
    return {
      result: false,
      errorMessage:
        'RecallGraph: the evidence review cannot be verified. Check the issue and app permissions.',
    }
  }
}
export const handler = resolver.getDefinitions()
