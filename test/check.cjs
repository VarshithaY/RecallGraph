const { test } = require('node:test'),
  assert = require('node:assert/strict')
const { analyze, brief, parse, signature, requireSameDraft } = require('../src/engine')
const sample = require('../sample.json')
const copy = (x) => JSON.parse(JSON.stringify(x))
test('original scope 2000 units and no known gaps', () => {
  const a = analyze(sample.original)
  assert.equal(a.after.total, 2000)
  assert.equal(a.after.held, 2000)
  assert.equal(a.after.review, false)
  assert.equal(a.stale, false)
})
test('expanded scope has 770 additional units despite 4/4 Done', () => {
  const a = analyze(sample.revised)
  assert.equal(a.delta, 770)
  assert.equal(a.after.done, 4)
  assert.equal(a.after.count, 4)
  assert.equal(a.after.review, true)
  assert.equal(a.stale, true)
  assert.deepEqual(a.added, ['AL-241'])
})
test('dispatch and missing proof remain separate', () => {
  const a = analyze(sample.revised)
  assert.equal(a.after.dispatched, 450)
  assert.equal(a.after.unknown, 320)
  assert.equal(a.after.held, 2000)
  assert.equal(a.after.gaps.length, 2)
})
test('exclude 700 outside current notice', () =>
  assert.equal(analyze(sample.revised).after.excludedUnits, 700))
test('partial recovery results in 2470 held and 300 dispatched', () => {
  const a = analyze(sample.recovery)
  assert.equal(a.after.held, 2470)
  assert.equal(a.after.dispatched, 300)
  assert.equal(a.after.unknown, 0)
  assert.equal(a.after.review, true)
  assert.equal(a.after.total, 2770)
})
test('quantity conservation for all snapshots', () => {
  for (const d of Object.values(sample))
    for (const s of [analyze(d).before, analyze(d).after])
      assert.equal(s.held + s.dispatched + s.unknown, s.total)
})
test('reject duplicate shipment', () => {
  const d = copy(sample.revised)
  d.current.shipments.push(d.current.shipments[0])
  assert.throws(() => analyze(d), /Duplicate shipment/)
})
test('reject double counted units', () => {
  const d = copy(sample.revised)
  d.current.shipments[2].held = 1
  d.current.shipments[2].holdRef = 'HOLD-NEW'
  assert.throws(() => analyze(d), /exceeds shipment/)
})
test('reject hold quantity without evidence ID', () => {
  const d = copy(sample.revised)
  d.current.shipments[0].holdRef = null
  assert.throws(() => analyze(d), /require a hold record/)
})
test('reject dispatch quantity without evidence ID', () => {
  const d = copy(sample.revised)
  d.current.shipments[2].dispatchRef = null
  assert.throws(() => analyze(d), /require a dispatch record/)
})
test('unknown lot is separate from confirmed quantity', () => {
  const d = copy(sample.revised)
  d.current.shipments[3].lot = null
  const a = analyze(d)
  assert.equal(a.after.unresolvedUnits, 320)
  assert.equal(a.after.total, 2450)
  assert.equal(a.after.review, true)
  assert.equal(a.after.unknown, 0)
})
test('missing current record from baseline is an exception', () => {
  const d = copy(sample.revised)
  d.current.shipments.splice(0, 1)
  assert.match(brief(analyze(d)), /Previously in-scope record missing/)
})
test('absent lot is an exception', () => {
  const d = copy(sample.revised)
  d.current.lots.push('AL-249')
  assert.match(brief(analyze(d)), /No matching records \| AL-249/)
})
test('open task is an exception despite recorded hold', () => {
  const d = copy(sample.original)
  d.current.shipments[0].task = 'OPEN'
  assert.match(brief(analyze(d)), /Open task/)
})
test('unverified linked task is an exception', () => {
  const d = copy(sample.original)
  d.current.shipments[0].task = 'UNVERIFIED'
  d.current.shipments[0].taskKey = 'QA-1'
  assert.match(brief(analyze(d)), /Unverified task.*QA-1/)
})
test('evidence draft expires after a scope change', () =>
  assert.throws(
    () => requireSameDraft(signature(sample.original), signature(sample.revised)),
    /Evidence changed/,
  ))
test('evidence draft expires after a quantity-only update', () =>
  assert.throws(
    () => requireSameDraft(signature(sample.revised), signature(sample.recovery)),
    /Evidence changed/,
  ))
test('evidence draft expires after source ID change even if totals equal', () => {
  const d = copy(sample.revised)
  d.current.shipments[0].holdRef = 'HOLD-NEW'
  assert.throws(() => requireSameDraft(signature(sample.revised), signature(d)), /Evidence changed/)
})
test('identical case does not expire draft', () =>
  assert.doesNotThrow(() =>
    requireSameDraft(signature(sample.revised), signature(parse(JSON.stringify(sample.revised)))),
  ))
test('reject changed scope under same notice revision', () => {
  const d = copy(sample.revised)
  d.current.revision = 1
  assert.throws(() => analyze(d), /Same revision/)
})
test('allow corrected evidence under same notice revision', () => {
  const d = copy(sample.original)
  d.current.shipments[0].holdRef = 'HOLD-NEW'
  assert.equal(analyze(d).stale, true)
})
test('reject negative and fractional counts', () => {
  for (const n of [-1, 1.1]) {
    const d = copy(sample.revised)
    d.current.shipments[0].held = n
    assert.throws(() => analyze(d), /whole number/)
  }
})
test('brief includes exact reviewer evidence', () => {
  const summary = brief(analyze(sample.revised))
  assert.match(summary, /SHIP-203.*row 3.*450 units.*BOL-203/)
  assert.match(summary, /SHIP-204.*row 4.*320 units.*record missing/)
  assert.match(summary, /700 units; exclusion is not clearance/)
})
test('reject duplicate lots and invalid input', () => {
  const d = copy(sample.revised)
  d.current.lots.push('AL-241')
  assert.throws(() => analyze(d), /Duplicate lot/)
  assert.throws(() => parse('not json'), /Invalid case/)
})

test('all recorded holds still require an explicit review', () => {
  const a = analyze(sample.resolved)
  assert.equal(a.after.held, 2770)
  assert.equal(a.after.dispatched, 0)
  assert.equal(a.after.unknown, 0)
  assert.equal(a.after.review, false)
  assert.equal(a.stale, true)
})
