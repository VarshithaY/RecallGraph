// Run from RecallGraph-v3 with node --test test/recall-scale.test.cjs
// Synthetic local engine tests only. No network requests or Jira writes.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parse, analyze } = require(require('node:path').resolve('src/engine.js'))

function scenario(n) {
  const shipments = Array.from({ length: n }, (_, i) => ({
    shipment: 'S' + i,
    lot: 'L' + (i % 25),
    batch: 'B' + i,
    units: 100,
    held: i === n - 1 ? 0 : 100,
    dispatched: i === n - 1 ? 60 : 0,
    dispatchRef: i === n - 1 ? 'D1' : null,
    holdRef: i === n - 1 ? null : 'H' + i,
    task: 'DONE',
    destination: 'DC' + (i % 10),
  }))
  const snapshot = (revision) => ({
    revision,
    lots: Array.from({ length: revision === 1 ? 24 : 25 }, (_, i) => 'L' + i),
    shipments,
  })
  return { notice: 'TEST', baseline: snapshot(1), current: snapshot(2) }
}
const run = (data) => analyze(parse(JSON.stringify(data)))
for (const n of [100, 500]) {
  test(n + ' shipments, 25 lots, 10 destinations, all imported tasks Done, two findings', () => {
    const { before, after, delta, added } = run(scenario(n))
    assert.equal(before.review, false)
    assert.deepEqual(added, ['L24'])
    assert.equal(delta, n * 4)
    assert.equal(after.done, n)
    assert.equal(after.total, n * 100)
    assert.equal(after.held, n * 100 - 100)
    assert.equal(after.dispatched, 60)
    assert.equal(after.unknown, 40)
    assert.equal(after.review, true)
    assert.equal(after.gaps.length, 2)
    assert.ok(after.gaps.every((g) => g.shipment === 'S' + (n - 1)))
    assert.ok(after.gaps.some((g) => g.units === 60 && g.ref === 'D1'))
    assert.ok(after.gaps.some((g) => g.units === 40 && g.ref === null))
  })
}
test('500 shipments, correction clears quantity gaps', () => {
  const data = scenario(500)
  data.current.shipments = structuredClone(data.current.shipments)
  Object.assign(data.current.shipments[499], {
    held: 100,
    holdRef: 'H499',
    dispatched: 0,
    dispatchRef: null,
  })
  const { after } = run(data)
  assert.equal(after.held, 50000)
  assert.equal(after.review, false)
  assert.equal(after.gaps.length, 0)
})
test('501 shipments rejected', () => assert.throws(() => run(scenario(501)), /500 shipment/))
test('oversized case rejected even within row limit', () => {
  const raw = JSON.stringify(scenario(500), null, 4)
  assert.ok(raw.length > 200000)
  assert.throws(() => parse(raw), /200 KB/)
})
