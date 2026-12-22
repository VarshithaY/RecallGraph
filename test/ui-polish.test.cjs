const test = require('node:test'),
  assert = require('node:assert/strict')
const fs = require('node:fs'),
  vm = require('node:vm')
class Element {
  constructor() {
    this.style = {}
    this.children = []
  }
  setAttribute() {}
  append(...xs) {
    this.children.push(...xs)
  }
  replaceChildren() {
    this.children = []
    this.textContent = ''
  }
}
function view(state, open = false) {
  const nodes = {}
  const document = {
    getElementById: (id) => (nodes[id] ??= new Element()),
    createElement: () => new Element(),
    createTextNode: String,
  }
  const context = {
    FORGE: false,
    Node: Element,
    document,
    require: (k) => require('../' + k.slice(2)),
  }
  vm.runInNewContext(fs.readFileSync('ui.js', 'utf8'), context)
  const doc = structuredClone(require('../sample.json').resolved)
  Object.assign(doc.current.shipments[0], { task: open ? 'OPEN' : 'DONE', taskKey: 'RC-3' })
  context.render(doc, { key: 'RC-2', receiptStatus: state, receipt: { revision: 2 } }, 'live')
  assert.equal(nodes.content.hidden, false, nodes.message?.textContent)
  return nodes
}
test('current approval stays green across baseline changes', () => {
  const n = view('current')
  assert.equal(n.verdict.className.trim(), 'panel status')
  assert.match(n.verdictTitle.textContent, /review current/)
  assert.match(n.findings.children[0].textContent, /recorded/)
})
test('open task identifies the blocker once', () => {
  const n = view('expired', true)
  assert.match(n.verdictBody.textContent, /Open task.*RC-3/)
  assert.equal(n.gapCount.textContent, '1 finding')
  assert.equal(n.findings.children[0].children[1].textContent.split('RC-3').length, 2)
})
test('no approval is distinct from expired approval', () => {
  assert.match(view('not-reviewed').verdictTitle.textContent, /approval required/)
  assert.match(view('expired').verdictTitle.textContent, /expired/)
  assert.match(view('unavailable').verdictTitle.textContent, /could not be verified/)
})
