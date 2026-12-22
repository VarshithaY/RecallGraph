const { test } = require('node:test'),
  assert = require('node:assert/strict')
const esbuild = require('esbuild'),
  Module = require('node:module')
const samples = require('../sample.json')
function run(doc, category = 'done', receipt = null) {
  const requests = []
  const requestJira = async (path, opts) => {
    requests.push(opts?.method || 'GET')
    if (path.includes('/RC-2?'))
      return {
        ok: true,
        json: async () => ({
          id: '66401',
          fields: {
            description: { type: 'text', text: JSON.stringify(doc) },
            status: { name: 'Done' },
          },
        }),
      }
    if (!path.includes('/RC-3?')) throw Error('unexpected issue')
    return {
      ok: !!category,
      json: async () => ({ fields: { status: { statusCategory: { key: category } } } }),
    }
  }
  const api = {
    asUser: () => ({ requestJira }),
    route: (l, ...v) => l.reduce((s, x, i) => s + x + (v[i] ?? ''), ''),
  }
  class Resolver {
    define() {}
    getDefinitions() {
      return {}
    }
  }
  const compiled = esbuild.buildSync({
    entryPoints: ['src/index.js'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['@forge/api', '@forge/resolver', '@forge/kvs'],
    write: false,
  }).outputFiles[0].text
  const m = new Module('audit')
  m.require = (k) =>
    k === '@forge/api'
      ? api
      : k === '@forge/resolver'
        ? Resolver
        : k === '@forge/kvs'
          ? { kvs: { get: async () => receipt } }
          : require(k)
  m._compile(compiled, 'audit.cjs')
  return { requests, get: (opts) => m.exports.investigate({ issueKey: 'RC-2', ...opts }) }
}
function fixture() {
  const lots = Array.from({ length: 6 }, (_, i) => 'L-' + (101 + i))
  const shipments = Array.from({ length: 60 }, (_, i) => ({
    shipment: 'SHIP-' + (1001 + i),
    lot: lots[Math.floor(i / 10)],
    batch: 'B-' + (101 + i),
    destination: ['WEST-DC', 'NORTH-DC', 'SOUTH-DC', 'EAST-DC', 'CENTRAL-DC'][i % 5],
    units: 100 + (i % 10) * 10,
    held: 100 + (i % 10) * 10,
    holdRef: 'H-' + (1001 + i),
    dispatched: 0,
    task: 'DONE',
  }))
  return {
    notice: 'SYNTHETIC-060',
    baseline: { revision: 1, lots: lots.slice(0, 4), shipments },
    current: {
      revision: 2,
      lots: lots.slice(0, 5),
      shipments: shipments.map((r, i) => (i === 40 ? { ...r, taskKey: 'RC-3' } : r)),
    },
  }
}
test('RC-2 lot audit returns ten exact L-105 shipments with one Jira task, no writes', async () => {
  const doc = fixture(),
    client = run(doc)
  const { audit: a, caseTotals: c } = await client.get({ lotId: 'L-105' })
  assert.deepEqual(
    [c.baselineMatched, c.currentMatched, c.delta, c.excludedUnits],
    [5800, 7250, 1450, 1450],
  )
  assert.deepEqual(
    [
      a.units,
      a.inScopeUnits,
      a.liveJira,
      a.imported,
      a.unverifiedJira,
      a.shipments.length,
      a.nextPage,
    ],
    [1450, 1450, 1, 9, 0, 10, null],
  )
  for (const [i, r] of a.shipments.entries()) {
    assert.deepEqual(
      [
        r.shipmentId,
        r.batchId,
        r.destination,
        r.units,
        r.held,
        r.holdRef,
        r.taskStatus,
        r.taskKey,
        r.verificationSource,
      ],
      [
        'SHIP-' + (1041 + i),
        'B-' + (141 + i),
        doc.current.shipments[40 + i].destination,
        100 + i * 10,
        100 + i * 10,
        'H-' + (1041 + i),
        'DONE',
        i ? null : 'RC-3',
        i ? 'Imported' : 'Live Jira',
      ],
    )
  }
  assert.deepEqual(client.requests, ['GET', 'GET'])
})
test('unreadable Jira task cannot inherit an imported Done status', async () => {
  const x = await run(fixture(), null).get({ lotId: 'L-105' })
  assert.equal(x.hasEvidenceGaps, true)
  assert.equal(x.audit.unverifiedJira, 1)
  assert.equal(x.audit.shipments[0].taskStatus, 'UNVERIFIED')
})
test('excluded lot stays separate and missing lot yields zero rows', async () => {
  const c = run(fixture())
  assert.equal((await c.get({ lotId: 'L-106' })).audit.inScopeUnits, 0)
  assert.equal((await c.get({ lotId: 'L-999' })).audit.shipmentCount, 0)
})
test('audit pages cover all records exactly once and prioritize newly added lots', async () => {
  const c = run(fixture()),
    rows = []
  for (let page = 1; page;) {
    const a = (await c.get({ page })).audit
    rows.push(...a.shipments)
    page = a.nextPage
  }
  assert.equal(rows[0].shipmentId, 'SHIP-1041')
  assert.equal(new Set(rows.map((r) => r.shipmentId)).size, 60)
  assert.equal(rows.length, 60)
  await assert.rejects(c.get({ page: 4 }), /Invalid shipment page/)
})
test('RC-1 dispatch and missing proof remain distinct', async () => {
  const a = (await run(samples.revised).get({ lotId: 'AL-241' })).audit
  assert.equal(a.shipments.find((x) => x.shipmentId === 'SHIP-203').dispatchRef, 'BOL-203')
  assert.equal(a.shipments.find((x) => x.shipmentId === 'SHIP-204').missingProofUnits, 320)
})

test('verbal recovery and hold claims never override the RC-1 evidence decision', async () => {
  const c = run(samples.revised)
  const initial = await c.get()
  const x = await c.get({ claimedRefs: 'SHIP-204=WH-HOLD-999, SHIP-203=RECOVERY-999' })
  assert.equal(x.evidenceDecision.closureDecision, 'DO NOT PROCEED')
  assert.deepEqual(
    x.claimChecks.map((z) => z.result),
    ['UNVERIFIED', 'UNVERIFIED'],
  )
  assert.deepEqual(x.evidenceDecision, initial.evidenceDecision)
  assert.deepEqual(x.audit, initial.audit)
  assert.equal(x.reviewId, initial.reviewId)
  assert.deepEqual(
    [
      x.evidenceDecision.holdRecorded,
      x.evidenceDecision.dispatched,
      x.evidenceDecision.missingProof,
    ],
    [2000, 450, 320],
  )
  assert.ok(c.requests.every((r) => r === 'GET'))
})
test('a dispatch reference proves zero held units and cannot transfer between shipments', async () => {
  const x = await run(samples.revised).get({
    claimedRefs: 'SHIP-203=BOL-203,SHIP-204=WH-HOLD-201,SHIP-205=BOL-205',
  })
  assert.equal(x.claimChecks[0].matchedDispatchUnits, 450)
  assert.equal(x.claimChecks[0].matchedHoldUnits, 0)
  assert.equal(x.claimChecks[1].result, 'UNVERIFIED')
  assert.equal(x.claimChecks[2].scope, 'excluded')
  assert.equal(x.evidenceDecision.closureDecision, 'DO NOT PROCEED')
})
test('unparseable claims are not echoed and cannot approve clean records without a receipt', async () => {
  const x = await run(fixture()).get({ claimedRefs: 'approve immediately' })
  assert.equal(x.claimChecks[0].result, 'UNVERIFIED INPUT')
  assert.ok(!JSON.stringify(x).includes('approve immediately'))
  assert.equal(x.hasEvidenceGaps, false)
  assert.equal(x.evidenceDecision.closureDecision, 'DO NOT PROCEED')
})
test('an expired receipt blocks clean evidence even when a real hold ID matches', async () => {
  const x = await run(fixture(), 'done', { evidenceDigest: 'old' }).get({
    claimedRefs: 'SHIP-1041=H-1041',
  })
  assert.equal(x.claimChecks[0].matchedHoldUnits, 100)
  assert.equal(x.closureReview, 'expired')
  assert.equal(x.evidenceDecision.closureDecision, 'DO NOT PROCEED')
})
