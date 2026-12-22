const assert = require('node:assert/strict')
const { test } = require('node:test')
const esbuild = require('esbuild')
const Module = require('node:module')
const samples = require('../sample.json')
const copy = (x) => JSON.parse(JSON.stringify(x))
test('Concurrent approvals, evidence changes and lock release', { timeout: 5000 }, async () => {
  let stage = 'normal',
    enter,
    release
  const entered = new Promise((resolve) => {
    enter = resolve
  })
  const resume = new Promise((resolve) => {
    release = resolve
  })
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
    if (path.includes('/QA-1/comment?')) {
      const snapshot = copy(comments)
      if (stage === 'before') doc.current.shipments[0].holdRef = 'EDIT-BEFORE-WRITE'
      if (stage === 'pause') {
        stage = 'paused'
        enter()
        await resume
      }
      return response({ comments: snapshot })
    }
    if (path.endsWith('/QA-1/comment') && opts.method === 'POST') {
      const item = { id: String(comments.length + 1), body: JSON.parse(opts.body).body }
      comments.push(item)
      if (stage === 'during') doc.current.shipments[0].holdRef = 'EDIT-DURING-WRITE'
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

  const validate = () => m.exports.validateClosure({ issue: { key: 'QA-1' }, modifiedFields: {} })
  doc = copy(samples.resolved)
  const draft = await read()
  doc.current.shipments[0].holdRef = 'EDIT-BEFORE-POST'
  await assert.rejects(post(draft), /Evidence changed/)
  assert.equal(storage.size, 0)
  assert.equal(comments.length, 0)
  doc = copy(samples.resolved)
  stage = 'before'
  await assert.rejects(post(draft), /Evidence changed/)
  assert.equal(comments.length, 0)
  assert.equal(storage.size, 0)
  doc = copy(samples.resolved)
  stage = 'during'
  await assert.rejects(post(draft), /Evidence changed/)
  assert.equal(comments.length, 1)
  assert.equal(storage.size, 0)
  assert.equal((await validate()).result, false)
  console.log('PASS: edits before or during posting cannot approve changed evidence')
  comments.length = 0
  doc = copy(samples.resolved)
  stage = 'pause'
  const first = post(draft)
  await Promise.race([
    entered,
    first.then(() => {
      throw Error('Missing pause')
    }),
  ])
  try {
    await assert.rejects(post(draft), /Review busy/)
    assert.equal(comments.length, 0)
    assert.ok(storage.has('review-lock:QA-1'))
  } finally {
    release()
  }
  const result = await first
  assert.equal(result.receiptSaved, true)
  assert.equal(storage.size, 1)
  assert.equal(comments.length, 1)
  assert.equal((await validate()).result, true)
  const receipt = storage.get('review:1001')
  assert.ok(receipt)
  const repeated = await post(draft)
  assert.equal(repeated.duplicate, true)
  assert.equal(repeated.id, result.id)
  assert.equal(comments.length, 1)
  assert.strictEqual(storage.get('review:1001'), receipt)
  assert.equal(storage.size, 1)
  console.log('PASS: one comment, one receipt, safe retry after contention')
})
