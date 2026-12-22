const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  esbuild = require('esbuild'),
  Module = require('node:module')
const samples = require('../sample.json')
const clone = (x) => JSON.parse(JSON.stringify(x))
test('mocked native graph: discover, explicitly map, read live statuses, retain links across stages, reject changed graph preview', async () => {
  const defs = {},
    kvs = new Map()
  let doc = clone(samples.original),
    taskKey = 'RC-2',
    deny = false,
    summary = 'RecallGraph DEMO RC-041'
  const response = (body, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => body })
  const requestJira = async (path, opt) => {
    if (path.includes('/RC-1?'))
      return response({
        id: '1234',
        fields: {
          summary,
          status: { name: 'To Do' },
          description: { type: 'doc', content: [{ type: 'text', text: JSON.stringify(doc) }] },
        },
      })
    if (path.includes('/RC-2?') || path.includes('/RC-3?'))
      return response({ fields: { status: { statusCategory: { key: 'done' } } } })
    if (path.endsWith('/RC-1') && opt?.method === 'PUT') {
      doc = JSON.parse(JSON.parse(opt.body).fields.description.content[0].content[0].text)
      return response({})
    }
    throw Error('unexpected Jira call ' + path)
  }
  const requestTeamworkGraph = async (q, v) => {
    assert.match(q, /customQuery/)
    assert.equal(v.queryParams.id, 'ari:cloud:jira:cloud-test:issue/1234')
    return response(page([childRow(taskKey, 'SHIP-201 — North DC')]), !deny)
  }
  const api = {
    asUser: () => ({ requestJira, requestTeamworkGraph }),
    asApp: () => ({ requestJira }),
  }
  class Resolver {
    define(k, v) {
      defs[k] = v
    }
    getDefinitions() {
      return defs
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
  const m = new Module('mock-graph')
  m.require = (k) =>
    k === '@forge/api'
      ? Object.assign(api, { route: (l, ...v) => l.reduce((s, x, i) => s + x + (v[i] ?? ''), '') })
      : k === '@forge/resolver'
        ? Resolver
        : k === '@forge/kvs'
          ? { kvs: { get: async (k) => kvs.get(k), set: async (k, v) => kvs.set(k, v) } }
          : require(k)
  m._compile(compiled, 'mock-graph.cjs')
  const context = { cloudId: 'cloud-test', extension: { issue: { key: 'RC-1' } } }
  const first = await defs.graphContext({ context })
  assert.equal(first.suggestions[0].key, 'RC-2')
  assert.equal(first.canApply, true)
  taskKey = 'RC-3'
  await assert.rejects(
    defs.applyGraphLinks({ context, payload: { preview: first.preview } }),
    /Evidence changed/,
  )
  assert.equal(doc.current.shipments[0].taskKey, undefined)
  taskKey = 'RC-2'
  assert.equal(
    (await defs.applyGraphLinks({ context, payload: { preview: first.preview } })).count,
    1,
  )
  assert.equal(doc.current.shipments[0].taskKey, 'RC-2')
  assert.match((await defs.read({ context })).taskMode, /1 row checked/)
  await defs.demoStage({ context, payload: { stage: 'revised' } })
  assert.equal(doc.current.shipments[0].taskKey, 'RC-2')
  summary = 'Actual business issue'
  assert.equal((await defs.graphContext({ context })).canApply, false)
  deny = true
  await assert.rejects(defs.graphContext({ context }), /Graph unavailable/)
  assert.match((await defs.read({ context })).summary, /450 dispatched/)
})

const { readHierarchy } = require('../src/graph.cjs')
function childRow(key, summary) {
  return {
    node: {
      columns: [
        {
          key: 'child',
          value: {
            __typename: 'CypherQueryResultNode',
            data: { __typename: 'JiraWorkItem', key, summary },
          },
        },
      ],
    },
  }
}
function page(edges, next = null) {
  return {
    data: { customQuery: { edges, pageInfo: { hasNextPage: next !== null, endCursor: next } } },
  }
}
const mock = (fn) => ({
  requestTeamworkGraph: async (...args) => ({ ok: true, json: () => fn(...args) }),
})
test('partial graph response rejects suggestions and hides raw messages', async () => {
  const body = page([childRow('RC-3', 'SHIP-201')])
  body.errors = [{ message: 'secret', extensions: { classification: 'DataFetchingException' } }]
  await assert.rejects(
    readHierarchy(
      mock(() => body),
      'test',
    ),
    (e) => e.message.includes('DataFetchingException') && !e.message.includes('secret'),
  )
})
test('persisted operation passes dynamic parent ARI and follows an empty filtered page', async () => {
  const cursors = []
  const result = await readHierarchy(
    mock((q, v, op) => {
      assert.ok(q.startsWith('query ' + op + '('))
      assert.equal(v.queryKey, '0544190c-655f-4af9-a17b-51fc4c7a06d9')
      assert.deepEqual(v.queryParams, { id: 'test-ari' })
      cursors.push(v.after)
      return v.after ? page([childRow('RC-3', 'SHIP-1041')]) : page([], 'second')
    }),
    'test-ari',
  )
  assert.deepEqual(cursors, [null, 'second'])
  assert.equal(result.data.children.edges[0].node.key, 'RC-3')
})
test('unreadable or unexpected child columns fail closed', async () => {
  for (const row of [null, { node: { columns: [] } }, childRow('RC-3', null)])
    await assert.rejects(
      readHierarchy(
        mock(() => page([row])),
        'test',
      ),
      /incomplete/,
    )
})
test('pagination cap blocks suggestions and repeated cursor fails closed', async () => {
  let n = 0
  const partial = await readHierarchy(
    mock(() => page([childRow('RC-3', 'SHIP-201')], String(++n))),
    'test',
  )
  const result = require('../src/graph.cjs').summarizeGraph(partial, samples.revised, 'RC-1')
  assert.equal(result.truncated, true)
  assert.deepEqual(result.suggestions, [])
  await assert.rejects(
    readHierarchy(
      mock(() => page([], 'same')),
      'test',
    ),
    /incomplete/,
  )
})
