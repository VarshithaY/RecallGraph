const { test } = require('node:test'),
  assert = require('node:assert/strict')
const {
  graphAri,
  QUERY,
  summarizeGraph,
  isBundledFixture,
  preserveCurrentLinks,
} = require('../src/graph.cjs')
const samples = require('../sample.json')
const clone = (x) => JSON.parse(JSON.stringify(x))
function graph(children = [], truncated = false) {
  const conn = (items, next = false) => ({
    edges: items.map(([key, title]) => ({ node: { id: key, key, title } })),
    pageInfo: { hasNextPage: next },
  })
  return { data: { children: conn(children, truncated) } }
}
test('Teamwork Graph ARI uses trusted numeric Jira ID', () => {
  assert.equal(graphAri('cloud-test', '1001'), 'ari:cloud:jira:cloud-test:issue/1001')
  assert.throws(() => graphAri('cloud-test', 'QA-1'))
  assert.match(QUERY, /customQuery/)
})
test('graph discovers exact shipment task and deduplicates children', () => {
  const data = graph([
    ['RC-2', 'SHIP-201 — North DC'],
    ['RC-2', 'SHIP-201 — North DC'],
    ['RC-9', 'General incident discussion'],
  ])
  const result = summarizeGraph(data, samples.revised, 'RC-1')
  assert.equal(result.items.length, 2)
  assert.deepEqual(result.items[0].relations, ['Child'])
  assert.deepEqual(
    result.suggestions.map((x) => [x.shipment, x.key]),
    [['SHIP-201', 'RC-2']],
  )
})
test("ambiguous, multiple-ID, partial-prefix and mapped records aren't automatically suggested", () => {
  const doc = clone(samples.revised)
  doc.current.shipments[0].taskKey = 'RC-2'
  const data = graph([
    ['RC-2', 'SHIP-201'],
    ['RC-3', 'SHIP-202'],
    ['RC-4', 'SHIP-202'],
    ['RC-7', 'SHIP-203 SHIP-204'],
    ['RC-8', 'SHIP-2050'],
  ])
  const result = summarizeGraph(data, doc, 'RC-1')
  assert.equal(result.mappedCount, 1)
  assert.equal(result.suggestions.length, 0)
  assert.equal(result.ambiguous[0].shipment, 'SHIP-202')
})
test('graph errors, incomplete data and truncation never authorize mappings', () => {
  assert.throws(() => summarizeGraph({ errors: [{ message: 'denied' }] }, samples.revised, 'RC-1'))
  assert.throws(() => summarizeGraph({ data: {} }, samples.revised, 'RC-1'))
  const r = summarizeGraph(graph([['RC-8', 'SHIP-201']], true), samples.revised, 'RC-1')
  assert.equal(r.truncated, true)
  assert.equal(r.suggestions.length, 0)
})
test('synthetic stage retains explicitly mapped Jira task keys without accepting altered quantities', () => {
  const d = clone(samples.revised)
  d.current.shipments[0].taskKey = 'RC-2'
  assert.equal(isBundledFixture(d, samples), true)
  assert.equal(preserveCurrentLinks(samples.resolved, d).current.shipments[0].taskKey, 'RC-2')
  d.current.shipments[0].held--
  assert.equal(isBundledFixture(d, samples), false)
})
