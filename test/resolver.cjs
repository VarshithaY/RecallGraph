const assert = require('node:assert/strict')
const { test } = require('node:test')
const esbuild = require('esbuild')
const Module = require('node:module')
const samples = require('../sample.json')
const copy = (x) => JSON.parse(JSON.stringify(x))
test('mocked Jira lifecycle: read, stale rejection, permission failure, duplicate prevention and Rovo result', async () => {
  const defs = {},
    comments = [],
    storage = new Map()
  let issueSummary = 'RecallGraph DEMO RC-041',
    descriptionOverride = undefined
  let doc = copy(samples.revised),
    issueStatus = 'Done',
    denyTask = false,
    denyIssue = false,
    taskStatus = 'done'
  doc.current.shipments[2].taskKey = 'QA-4'
  const adf = (text) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  const response = (v, ok = true) => ({ ok, json: async () => v })
  const requestJira = async (path, opts) => {
    if (path.includes('/QA-4?'))
      return response({ fields: { status: { statusCategory: { key: taskStatus } } } }, !denyTask)
    if (path.includes('/QA-1?'))
      return response(
        {
          id: '1001',
          fields: {
            summary: issueSummary,
            description:
              descriptionOverride === undefined ? adf(JSON.stringify(doc)) : descriptionOverride,
            status: { name: issueStatus },
            updated: '2026-12-21T12:00:00Z',
          },
        },
        !denyIssue,
      )
    if (path.includes('/QA-1/comment?')) return response({ comments })
    if (path.endsWith('/QA-1/comment') && opts.method === 'POST') {
      const item = { id: String(comments.length + 1), body: JSON.parse(opts.body).body }
      comments.push(item)
      return response(item)
    }
    if (path.endsWith('/QA-1') && opts.method === 'PUT') {
      descriptionOverride = JSON.parse(opts.body).fields.description
      doc = JSON.parse(descriptionOverride.content[0].content[0].text)
      descriptionOverride = undefined
      return response({})
    }
    throw Error('Unexpected Jira request ' + path)
  }
  const API = { asUser: () => ({ requestJira }), asApp: () => ({ requestJira }) }
  const route = (l, ...v) => l.reduce((s, x, i) => s + x + (v[i] ?? ''), '')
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
  const m = new Module('mock-forge')
  m.require = (k) =>
    k === '@forge/api'
      ? Object.assign(API, { route })
      : k === '@forge/resolver'
        ? Resolver
        : k === '@forge/kvs'
          ? {
              kvs: {
                get: async (k) => storage.get(k),
                delete: async (k) => storage.delete(k),
                set: async (k, v, options) => {
                  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && storage.has(k))
                    throw Error('Key exists')
                  storage.set(k, v)
                },
              },
            }
          : require(k)
  m._compile(compiled, 'mock-forge.cjs')
  const context = { extension: { issue: { key: 'QA-1' } } },
    read = () => defs.read({ context }),
    post = (x) => defs.post({ context, payload: x })
  let initial = await read()
  assert.match(initial.summary, /450 dispatched/)
  assert.match(initial.taskMode, /1 row checked/)
  const agent = await m.exports.investigate({ issueKey: 'QA-1' })
  assert.equal(agent.summary, initial.summary)
  doc.current.shipments[2].held = 150
  doc.current.shipments[2].dispatched = 300
  doc.current.shipments[2].holdRef = 'RECOVERY-203'
  await assert.rejects(post(initial), /Evidence changed/)
  assert.equal(comments.length, 0)
  const recovery = await read()
  assert.match(recovery.summary, /300 dispatched/)
  const posted = await post(recovery)
  assert.equal(posted.duplicate, false)
  assert.equal((await post(recovery)).duplicate, true)
  assert.equal(comments.length, 1)
  taskStatus = 'indeterminate'
  await assert.rejects(post(recovery), /Evidence changed/)
  denyTask = true
  assert.match((await read()).summary, /Unverified task/)
  denyIssue = true
  await assert.rejects(read(), /Unable to read/)
  denyIssue = false
  denyTask = false
  taskStatus = 'done'
  const validate = (modifiedFields = {}) =>
    m.exports.validateClosure({ issue: { key: 'QA-1' }, modifiedFields })
  assert.equal((await validate()).result, false)
  doc = copy(samples.resolved)
  assert.equal((await validate()).result, false, 'clean evidence alone does not approve closure')
  const ready = await read()
  assert.equal(ready.receiptStatus, 'not-reviewed')
  const approval = await post(ready)
  assert.equal(approval.receiptSaved, true)
  const count = comments.length
  const [key, original] = [...storage.entries()][0]
  const retry = await post(ready)
  assert.equal(retry.duplicate, true)
  assert.equal(retry.id, approval.id)
  assert.equal(retry.receiptSaved, true)
  assert.equal(comments.length, count)
  assert.strictEqual(storage.get(key), original, 'Retry must preserve the original receipt')
  storage.delete(key)
  assert.equal((await post(ready)).receiptSaved, true)
  assert.equal(storage.get(key).commentId, String(approval.id))
  assert.equal(comments.length, count)
  console.log('PASS: original receipt preserved and missing receipt recovered')
  assert.equal((await read()).receiptStatus, 'current')
  assert.equal((await validate()).result, true)
  doc.current.shipments[0].holdRef = 'HOLD-CHANGED'
  assert.equal((await read()).receiptStatus, 'expired')
  assert.equal((await validate()).result, false)
  doc = copy(samples.resolved)
  assert.equal(
    (await validate({ description: adf(JSON.stringify(samples.revised)) })).result,
    false,
  )
  issueSummary = 'PRODUCTION RECALL'
  await assert.rejects(
    defs.demoStage({ context, payload: { stage: 'revised' } }),
    /disposable issue/,
  )
  issueSummary = 'RecallGraph DEMO RC-041'
  descriptionOverride = adf('custom production description')
  await assert.rejects(defs.demoStage({ context, payload: { stage: 'revised' } }), /non-demo/)
  descriptionOverride = null
  await defs.demoStage({ context, payload: { stage: 'original' } })
  const old = await read()
  assert.match(old.summary, /2000 hold-recorded/)
  await defs.demoStage({ context, payload: { stage: 'revised' } })
  await assert.rejects(post(old), /Evidence changed/)
  assert.equal((await validate()).result, false)
})
