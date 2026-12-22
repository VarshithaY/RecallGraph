// Run from the repository root. All Forge and Jira operations use isolated in-memory mocks.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const local = Module.createRequire(require('node:path').resolve('package.json'))
const doc = local('./sample.json').resolved
const bundle = local('esbuild').buildSync({
  entryPoints: ['src/index.js'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['@forge/api', '@forge/resolver', '@forge/kvs'],
  write: false,
}).outputFiles[0].text
function mock() {
  const defs = {},
    comments = [],
    db = new Map(),
    fault = { name: '' }
  class Resolver {
    define(k, v) {
      defs[k] = v
    }
    getDefinitions() {
      return defs
    }
  }
  const ok = (body) => ({ ok: true, status: 200, json: async () => structuredClone(body) })
  async function requestJira(url, opts = {}) {
    const f = fault.name
    if (url.includes('/QA-1?')) {
      if (f === 'issue') return { ok: false, status: 503 }
      return ok({
        id: '1001',
        fields: {
          summary: 'RecallGraph DEMO RC-041',
          status: { name: 'To Do' },
          description: { type: 'text', text: JSON.stringify(doc) },
        },
      })
    }
    if (url.includes('/QA-1/comment?'))
      return f === 'lookup' ? { ok: false, status: 429 } : ok({ comments })
    if (url.endsWith('/QA-1/comment') && opts.method === 'POST') {
      if (f === 'post') return { ok: false, status: 403 }
      const item = { id: String(comments.length + 1), body: JSON.parse(opts.body).body }
      comments.push(item)
      if (f === 'timeout') throw Error('Simulated response lost')
      return ok(item)
    }
    throw Error('Unexpected mock request ' + url)
  }
  const api = {
    asUser: () => ({ requestJira }),
    asApp: () => ({ requestJira }),
    route: (l, ...v) => String.raw(l, ...v),
  }
  const kvs = {
    async get(k) {
      if (fault.name === 'read') throw Error('Read unavailable')
      return db.get(k)
    },
    async set(k, v, o) {
      if (fault.name === 'write' && k.startsWith('review:')) throw Error('Write unavailable')
      if (fault.name === 'lock' && k.startsWith('review-lock:')) throw Error('Lock unavailable')
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && db.has(k)) throw Error('Busy')
      db.set(k, v)
    },
    async delete(k) {
      db.delete(k)
    },
  }
  const m = new Module('recovery')
  m.require = (k) =>
    k === '@forge/api'
      ? api
      : k === '@forge/resolver'
        ? Resolver
        : k === '@forge/kvs'
          ? { kvs }
          : local(k)
  m._compile(bundle, 'mock-recovery.cjs')
  const issue = { key: 'QA-1' },
    context = { extension: { issue } }
  return {
    db,
    comments,
    fault,
    read: () => defs.read({ context }),
    post: (payload) => defs.post({ context, payload }),
    validate: () => m.exports.validateClosure({ issue, modifiedFields: {} }),
  }
}
for (const [name, label, expected] of [
  ['issue', 'Jira issue read fails (503)', /Unable to read/],
  ['lookup', 'Comment lookup rate limited (429)', /Unable to check/],
  ['post', 'Jira rejects comment (403)', /Comment failed/],
  ['timeout', 'Comment saved but response lost', /Simulated response lost/],
  ['lock', 'Review lock unavailable', /Review busy/],
  ['read', 'Receipt read unavailable', /Cannot verify/],
  ['write', 'Receipt write fails after comment'],
]) {
  test(label + ' — closure blocked, retry recovers', async () => {
    const h = mock(),
      draft = await h.read()
    h.fault.name = name
    if (expected) await assert.rejects(h.post(draft), expected)
    else {
      const result = await h.post(draft)
      assert.equal(result.receiptError, true)
      assert.equal(result.receiptSaved, false)
    }
    const posted = name === 'timeout' || name === 'write'
    assert.equal(h.comments.length, Number(posted))
    assert.equal(h.db.size, 0, 'No receipt or lock should remain')
    assert.equal((await h.validate()).result, false)
    h.fault.name = ''
    assert.equal((await h.validate()).result, false, 'Recovery alone must not approve')
    const result = await h.post(await h.read())
    assert.equal(result.duplicate, posted)
    assert.equal(result.receiptSaved, true)
    assert.equal(h.comments.length, 1)
    assert.equal(h.db.size, 1)
    assert.equal(h.db.get('review:1001').commentId, h.comments[0].id)
    assert.equal((await h.validate()).result, true)
  })
}
test('Existing approval unavailable during storage outage and preserved after recovery', async () => {
  const h = mock()
  await h.post(await h.read())
  const original = h.db.get('review:1001')
  assert.equal((await h.validate()).result, true)
  h.fault.name = 'read'
  assert.equal((await h.validate()).result, false)
  h.fault.name = ''
  assert.equal((await h.validate()).result, true)
  assert.strictEqual(h.db.get('review:1001'), original)
  assert.equal(h.comments.length, 1)
})
