const { analyze, brief, parse, signature, requireSameDraft } = require('./src/engine')
const samples = require('./sample.json')
const $ = (id) => document.getElementById(id)
const fmt = (n) => Number(n).toLocaleString('en-US')
let current = null,
  live = null,
  draft = null,
  working = false
let invoke
if (FORGE) {
  invoke = require('@forge/bridge').invoke
}
const tag = (label, kind = '') => {
  const el = document.createElement('span')
  el.className = 'tag ' + kind
  el.textContent = label
  return el
}
function text(tagName, s, cls) {
  const e = document.createElement(tagName)
  e.textContent = s
  if (cls) e.className = cls
  return e
}
function message(s = '', cls = '') {
  const e = $('message')
  e.textContent = s
  e.className = cls
}
function addCell(tr, value, small) {
  const td = document.createElement('td')
  if (value instanceof Node) td.append(value)
  else td.textContent = value
  if (small) td.append(text('small', small))
  tr.append(td)
}
let graphPreview = null
function clearGraph() {
  graphPreview = null
  $('graphApply').hidden = true
  $('graphResults').replaceChildren()
  $('graphMessage').textContent =
    'Find Jira child work items via Atlassian Teamwork Graph. Read-only until you explicitly apply synthetic demo suggestions.'
}

function render(doc, source, mode) {
  try {
    const a = analyze(doc),
      { before, after } = a
    const identity = source?.digest || signature(a.doc)
    if (draft && draft.identity !== identity) {
      draft = null
      $('draftBox').hidden = true
      $('draftStatus').textContent =
        'Previous draft expired because the notice, shipment evidence or task status changed. Prepare a new review.'
      $('draftStatus').className = 'error'
    }
    current = a
    live = source
    $('receiptBox').hidden = !source
    $('graphBox').hidden = !source
    clearGraph()
    if (source) {
      const state = source.receiptStatus
      const passes = !after.review && state === 'current'
      $('receiptTag').className = 'tag ' + (passes ? 'green' : 'amber')
      $('receiptTag').textContent = passes ? 'Evidence check passed' : 'Closure review required'
      $('receipt').textContent = passes
        ? 'Current human review recorded · v' +
          source.receipt.revision +
          ' · record ' +
          source.receipt.digest +
          ' · Jira comment ' +
          source.receipt.commentId
        : after.review
          ? 'Evidence exceptions remain. A posted investigation note does not authorize closure.'
          : state === 'expired'
            ? 'The prior approval no longer matches these records. Prepare a fresh review.'
            : state === 'unavailable'
              ? 'Approval storage cannot be verified. Closure check fails closed.'
              : 'No current approved review. Prepare and approve the draft.'
    }
    $('content').hidden = false
    $('editor').hidden = !!source
    $('mode').textContent = source ? 'LIVE JIRA · ' + source.key : 'LOCAL · SYNTHETIC / IMPORTED'
    $('notice').textContent =
      doc.notice +
      (source
        ? ' · ' + source.key + ' · Status at last read: ' + source.issueStatus
        : ' · Supplier quality')
    $('caseData').value = JSON.stringify(a.doc, null, 2)
    for (const id of ['first', 'revised', 'recovery', 'resolved'])
      $(id).setAttribute('aria-pressed', String(mode === id))
    const state = source?.receiptStatus
    const approved = state === 'current' && !after.review
    const reasons = [...new Set(after.gaps.map((g) => g.type))]
    const issues = reasons.map((type) => {
      const group = after.gaps.filter((g) => g.type === type)
      const first = group[0]
      const detail =
        type === 'Dispatch exposure'
          ? fmt(after.dispatched) + ' units'
          : type === 'Missing hold evidence'
            ? fmt(after.unknown) + ' units'
            : [first.shipment || first.lot, first.taskKey].filter(Boolean).join(' / ')
      return (
        type +
        ' — ' +
        detail +
        (group.length > 1 && type !== 'Dispatch exposure' && type !== 'Missing hold evidence'
          ? ' (' + group.length + ' findings)'
          : '')
      )
    })
    $('verdict').className = 'panel status ' + (after.review ? 'alert' : approved ? '' : 'notice')
    $('verdictTitle').textContent = after.review
      ? 'Review required'
      : approved
        ? 'Evidence review current'
        : state === 'expired'
          ? 'Review expired · reapproval required'
          : state === 'unavailable'
            ? 'Approval could not be verified'
            : source
              ? 'No gaps · approval required'
              : 'Preview · no evidence gaps'
    $('verdictBody').textContent = after.review
      ? (issues.join(' · ') || 'No shipments matched this notice.') + '. See exceptions below.'
      : approved
        ? 'All matched units have hold records. Quality must independently verify physical containment.'
        : state === 'expired'
          ? 'The approved evidence differs from the current records. Review the changes before closure.'
          : state === 'unavailable'
            ? 'Retry the Jira read before closure.'
            : 'All matched units have recorded holds. Human review is required before closure.'
    $('reviewState').className = 'tag grey'
    $('reviewState').textContent = a.stale ? 'Changed since baseline' : 'Matches baseline'
    $('metrics').replaceChildren()
    for (const [label, number, detail, danger] of [
      [
        'In-scope tasks Done',
        after.done + ' / ' + after.count,
        source
          ? after.included.filter((r) => r.taskKey && r.task !== 'UNVERIFIED').length +
            ' checked in Jira · ' +
            after.included.filter((r) => !r.taskKey).length +
            ' imported · ' +
            after.included.filter((r) => r.taskKey && r.task === 'UNVERIFIED').length +
            ' unreadable'
          : 'Supplied task statuses',
        after.done < after.count,
      ],
      [
        'Matched units',
        fmt(after.total),
        (a.delta >= 0 ? '+' : '') + fmt(a.delta) + ' versus baseline',
        false,
      ],
      ['Dispatched', fmt(after.dispatched), 'Recorded as outside hold', after.dispatched > 0],
      ['Missing proof', fmt(after.unknown), 'Matched units with no disposition', after.unknown > 0],
    ]) {
      const el = document.createElement('div')
      el.className = 'metric' + (danger ? ' danger' : '')
      el.append(text('div', label, 'sub'), text('strong', number), text('em', detail))
      $('metrics').append(el)
    }
    $('recon').textContent =
      (after.total ? ((after.held / after.total) * 100).toFixed(1) : '0.0') +
      '% hold-recorded · ' +
      fmt(after.total) +
      ' matched units'
    const parts = [
      ['Hold recorded', after.held, 'held'],
      ['Dispatched', after.dispatched, 'sent'],
      ['Missing proof', after.unknown, 'unknown'],
    ]
    $('bar').replaceChildren()
    $('legend').replaceChildren()
    $('bar').setAttribute('aria-label', parts.map(([l, n]) => l + ' ' + fmt(n)).join(', '))
    for (const [l, n, c] of parts) {
      const bar = document.createElement('div')
      bar.className = c
      bar.style.width = (after.total ? (n / after.total) * 100 : 0) + '%'
      $('bar').append(bar)
      const leg = document.createElement('b'),
        dot = document.createElement('span')
      dot.className = 'dot ' + c
      leg.append(dot, document.createTextNode(fmt(n) + ' ' + l.toLowerCase()))
      $('legend').append(leg)
    }
    $('excluded').textContent =
      fmt(after.excludedUnits) +
      ' units outside this notice. ' +
      fmt(after.unresolvedUnits) +
      ' units with unknown lot membership. Neither is certified safe.'
    $('compare').replaceChildren()
    for (const [l, rev, total] of [
      ['Reviewed baseline', a.doc.baseline.revision, before.total],
      ['Current notice', a.doc.current.revision, after.total],
    ]) {
      const el = document.createElement('div')
      el.append(text('div', l + ' · v' + rev, 'sub'), text('strong', fmt(total) + ' units'))
      $('compare').append(el)
    }
    $('delta').textContent =
      'Added lots: ' +
      (a.added.join(', ') || 'None') +
      ' · Removed lots: ' +
      (a.removed.join(', ') || 'None')
    const changes = $('changes')
    changes.replaceChildren()
    const entries = a.changed.map((x) => x.shipment + ' ' + x.change.toLowerCase())
    if (entries.length > 3) {
      const details = document.createElement('details')
      details.append(
        text(
          'summary',
          entries.length +
            ' changes across ' +
            new Set(a.changed.map((x) => x.shipment)).size +
            ' shipments',
        ),
      )
      const list = document.createElement('ul')
      for (const entry of entries) list.append(text('li', entry))
      details.append(list)
      changes.append(details)
    } else changes.textContent = entries.join(' · ') || 'No recorded shipment or scope changes.'
    $('findings').replaceChildren()
    $('gapCount').textContent =
      after.gaps.length + (after.gaps.length === 1 ? ' finding' : ' findings')
    if (!after.gaps.length)
      $('findings').append(
        text(
          'p',
          approved
            ? 'No outstanding exceptions. Human evidence review recorded.'
            : 'No exceptions found in the supplied rows.',
        ),
      )
    for (const g of after.gaps) {
      const e = document.createElement('article')
      e.className = 'finding' + (g.type === 'Dispatch exposure' ? ' danger' : '')
      const head = document.createElement('div')
      head.className = 'main'
      head.append(
        text('h3', (g.shipment || g.lot) + ' · ' + g.type),
        tag(
          g.units == null
            ? g.type === 'No matching records'
              ? 'Check lot'
              : 'Check status'
            : fmt(g.units) + ' units',
          g.type === 'Dispatch exposure' ? 'red' : 'amber',
        ),
      )
      e.append(
        head,
        text(
          'small',
          [
            g.record ? 'Row ' + g.record : null,
            g.batch,
            g.ref && g.ref !== g.taskKey
              ? 'Evidence ' + g.ref
              : g.type === 'Missing hold evidence'
                ? 'Disposition reference missing'
                : null,
            g.taskKey ? 'Task ' + g.taskKey : null,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        text('p', g.next),
      )
      $('findings').append(e)
    }
    $('rows').replaceChildren()
    for (const r of after.rows) {
      const tr = document.createElement('tr')
      if (r.scope === 'excluded') tr.className = 'excluded'
      addCell(tr, r.shipment, r.lot + ' / ' + r.batch + ' · row ' + r.record)
      addCell(
        tr,
        tag(
          r.scope,
          r.scope === 'included' ? 'green' : r.scope === 'unresolved' ? 'amber' : 'grey',
        ),
      )
      addCell(tr, fmt(r.units), r.destination || 'Destination unknown')
      addCell(
        tr,
        tag(r.task, r.task === 'DONE' ? 'green' : 'amber'),
        r.taskKey
          ? source
            ? r.taskKey + (r.task === 'UNVERIFIED' ? ' · unreadable' : ' · checked')
            : r.taskKey + ' · supplied'
          : 'Imported',
      )
      addCell(tr, fmt(r.held), r.holdRef || '—')
      addCell(tr, fmt(r.dispatched), r.dispatchRef || '—')
      addCell(tr, r.unknown ? tag(fmt(r.unknown), 'amber') : '0')
      $('rows').append(tr)
    }
  } catch (e) {
    current = null
    live = null
    draft = null
    $('content').hidden = true
    $('editor').hidden = false
    message(e.message, 'error')
  }
}
function sample(mode) {
  message()
  render(samples[mode === 'first' ? 'original' : mode], null, mode)
}
$('first').onclick = () => sample('first')
$('revised').onclick = () => sample('revised')
$('recovery').onclick = () => sample('recovery')
$('resolved').onclick = () => sample('resolved')
$('run').onclick = () => {
  try {
    message()
    render(parse($('caseData').value), null, 'import')
  } catch (e) {
    current = null
    draft = null
    $('content').hidden = true
    message(e.message, 'error')
  }
}
$('prepare').onclick = () => {
  if (!current) return
  const summary = live?.summary || brief(current)
  draft = { identity: live?.digest || signature(current.doc), summary }
  $('draft').textContent = summary
  $('draftBox').hidden = false
  $('draftStatus').className = ''
  $('draftStatus').textContent =
    'Draft prepared for current records. Verify the evidence and approve the exact draft.'
  $('post').textContent = live
    ? 'Approve and post review comment'
    : 'Confirm draft (simulation only)'
  $('postMode').textContent = live
    ? 'The server rereads the issue and linked task states before posting. A changed case requires a new review.'
    : 'This is a local rehearsal. Nothing is sent to Jira.'
}
$('post').onclick = async () => {
  if (!draft || working) return
  const active = draft
  const source = live
  $('post').disabled = true
  working = true
  try {
    requireSameDraft(active.identity, source?.digest || signature(current.doc))
    if (source) {
      const result = await invoke('post', { digest: active.identity, summary: active.summary })
      draft = null
      const x = await invoke('read')
      render(x.doc, x, 'live')
      message(
        (result.duplicate
          ? 'Existing comment ' + result.id + ' found. No repeat was posted.'
          : 'Review comment ' + result.id + ' posted to ' + source.key + '.') +
          (result.receiptSaved
            ? ' Current evidence approval recorded.'
            : result.receiptError
              ? ' Approval storage failed; closure remains blocked.'
              : ' Evidence exceptions remain; this is an investigation note.'),
        result.receiptError ? 'error' : 'success',
      )
    } else {
      message('Simulation only: current draft confirmed. No Jira data changed.', 'success')
    }
    $('draftStatus').textContent = 'Review draft confirmed.'
    $('draftStatus').className = 'success'
  } catch (e) {
    message(e.message, 'error')
    $('draftStatus').textContent =
      'Draft cannot be posted. Load current Jira data and prepare a fresh review.'
    $('draftStatus').className = 'error'
  } finally {
    working = false
    $('post').disabled = false
    draft = null
    $('draftBox').hidden = true
  }
}
if (FORGE) {
  $('live').hidden = false
  $('demoBox').hidden = false
  $('graphRead').onclick = async () => {
    if (working || !live) return
    working = true
    $('graphRead').disabled = true
    clearGraph()
    $('graphMessage').textContent = 'Querying Atlassian Teamwork Graph…'
    try {
      const g = await invoke('graphContext')
      graphPreview = g
      $('graphMessage').textContent =
        g.items.length +
        (g.items.length === 1 ? ' child work item · ' : ' child work items · ') +
        g.mappedCount +
        ' already mapped · ' +
        g.suggestions.length +
        (g.suggestions.length === 1 ? ' shipment suggestion.' : ' shipment suggestions.') +
        (g.truncated ? ' Results are capped; suggestions disabled.' : '') +
        ' Empty or missing results can reflect indexing or permissions, not absence of work.'
      const host = $('graphResults')
      for (const item of g.items) {
        const div = document.createElement('div')
        div.className = 'finding'
        const candidate = g.suggestions.find((x) => x.key === item.key)
        div.append(
          text('h3', item.key + ' · ' + item.title),
          text(
            'p',
            item.relations.join(' · ') +
              (item.mapped
                ? ' · already mapped'
                : candidate
                  ? ' · suggested for ' + candidate.shipment
                  : ' · investigate relevance'),
          ),
        )
        host.append(div)
      }
      for (const item of g.ambiguous)
        host.append(
          text(
            'p',
            item.shipment +
              ' has multiple candidates: ' +
              item.keys.join(', ') +
              '. Verify manually.',
            'error',
          ),
        )
      if (g.notSeen.length)
        host.append(
          text(
            'p',
            'Mapped Jira tasks not visible in this graph query: ' +
              g.notSeen.join(', ') +
              '. Only child work items are queried.',
          ),
        )
      $('graphApply').hidden = !(g.canApply && g.suggestions.length)
    } catch (e) {
      $('graphMessage').textContent =
        'Graph not available: ' + e.message + ' Core Jira evidence review remains available.'
    } finally {
      working = false
      $('graphRead').disabled = false
    }
  }
  $('graphApply').onclick = async () => {
    if (working || !graphPreview || !live) return
    working = true
    $('graphApply').disabled = true
    try {
      const result = await invoke('applyGraphLinks', { preview: graphPreview.preview })
      const x = await invoke('read')
      render(x.doc, x, 'live')
      clearGraph()
      message(
        result.count +
          ' synthetic shipment task links added after explicit approval; statuses reread from Jira. Previous evidence drafts must be refreshed.',
        'success',
      )
    } catch (e) {
      message(e.message, 'error')
    } finally {
      working = false
      $('graphApply').disabled = false
    }
  }

  const buttons = {
    demoOriginal: 'original',
    demoRevised: 'revised',
    demoRecovery: 'recovery',
    demoResolved: 'resolved',
  }
  for (const [id, stage] of Object.entries(buttons))
    $(id).onclick = async () => {
      if (working) return
      working = true
      for (const k of Object.keys(buttons)) $(k).disabled = true
      try {
        await invoke('demoStage', { stage })
        if (draft && live) {
          message(
            'Jira records changed. Your earlier draft is still visible: try approving it to demonstrate server-side stale rejection, then read the current Jira issue.',
            'error',
          )
        } else {
          const x = await invoke('read')
          render(x.doc, x, 'live')
          message('Synthetic ' + stage + ' fixture loaded into ' + x.key + '.', 'success')
        }
      } catch (e) {
        message(e.message, 'error')
      } finally {
        working = false
        for (const k of Object.keys(buttons)) $(k).disabled = false
      }
    }
  $('live').onclick = async () => {
    if (working) return
    working = true
    $('live').disabled = true
    try {
      message('Reading the Jira issue and linked tasks…')
      const x = await invoke('read')
      render(x.doc, x, 'live')
      message(
        'Loaded ' + x.key + '. After a status change, select Read current Jira issue to refresh.',
      )
    } catch (e) {
      message(e.message, 'error')
    } finally {
      working = false
      $('live').disabled = false
    }
  }
}
sample('first')
