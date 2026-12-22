const idPattern = /^[A-Z0-9][A-Z0-9_.-]{0,47}$/
const keyPattern = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/
function assert(ok, message) {
  if (!ok) throw Error(message)
}
function id(x, label) {
  assert(typeof x === 'string' && idPattern.test(x), label + ' must be an uppercase record ID.')
  return x
}
function integer(n, label) {
  assert(
    Number.isSafeInteger(n) && n >= 0 && n <= 100000000,
    label + ' must be a nonnegative whole number.',
  )
  return n
}
function snapshot(s, label) {
  assert(s && typeof s === 'object', label + ' is required.')
  assert(
    Number.isInteger(s.revision) && s.revision > 0,
    label + ' revision must be a positive integer.',
  )
  assert(
    Array.isArray(s.lots) && s.lots.length > 0 && s.lots.length <= 100,
    label + ' requires 1–100 supplier lot IDs.',
  )
  const lots = s.lots.map((x) => id(x, 'Lot'))
  assert(new Set(lots).size === lots.length, 'Duplicate lot in ' + label)
  assert(
    Array.isArray(s.shipments) && s.shipments.length > 0 && s.shipments.length <= 500,
    label + ' requires 1–500 shipment records.',
  )
  const seen = new Set()
  const shipments = s.shipments.map((r, i) => {
    const location = label + ' record ' + (i + 1)
    const shipment = id(r.shipment, location + ' shipment')
    assert(!seen.has(shipment), 'Duplicate shipment ' + shipment + ' in ' + label)
    seen.add(shipment)
    const lot = r.lot === null || r.lot === '' ? 'UNKNOWN' : id(r.lot, location + ' lot')
    const batch = id(r.batch, location + ' batch')
    const units = integer(r.units, location + ' units')
    assert(units > 0, location + ' must have positive units.')
    const held = integer(r.held, location + ' held quantity')
    const dispatched = integer(r.dispatched, location + ' dispatched quantity')
    assert(held + dispatched <= units, location + ' evidence exceeds shipment quantity.')
    const holdRef = r.holdRef ? id(r.holdRef, location + ' hold evidence') : null
    const dispatchRef = r.dispatchRef ? id(r.dispatchRef, location + ' dispatch evidence') : null
    assert(!held || holdRef, location + ' held units require a hold record ID.')
    assert(!dispatched || dispatchRef, location + ' dispatched units require a dispatch record ID.')
    assert(['OPEN', 'DONE', 'UNVERIFIED'].includes(r.task), location + ' invalid task state.')
    const taskKey = r.taskKey || null
    assert(!taskKey || keyPattern.test(taskKey), location + ' invalid Jira task key.')
    const destination = r.destination ? id(r.destination, location + ' destination') : null
    return {
      shipment,
      lot,
      batch,
      units,
      held,
      dispatched,
      holdRef,
      dispatchRef,
      task: r.task,
      taskKey,
      destination,
    }
  })
  return { revision: s.revision, lots, shipments }
}
function normalise(input) {
  assert(input && typeof input === 'object', 'Enter a RecallGraph case.')
  const notice = id(input.notice, 'Notice')
  const baseline = snapshot(input.baseline, 'Approved baseline'),
    current = snapshot(input.current, 'Current notice')
  assert(
    current.revision >= baseline.revision,
    'Current revision cannot precede the reviewed baseline.',
  )
  if (current.revision === baseline.revision)
    assert(
      JSON.stringify([...current.lots].sort()) === JSON.stringify([...baseline.lots].sort()),
      'Same revision cannot change the lot scope.',
    )
  return { notice, baseline, current }
}
const sum = (rs, key) => rs.reduce((s, r) => s + r[key], 0)
function evaluate(s) {
  const rows = s.shipments.map((r, i) => {
    const scope =
      r.lot === 'UNKNOWN' ? 'unresolved' : s.lots.includes(r.lot) ? 'included' : 'excluded'
    const unknown = r.units - r.held - r.dispatched
    return { ...r, record: i + 1, scope, unknown }
  })
  const included = rows.filter((r) => r.scope === 'included'),
    unresolved = rows.filter((r) => r.scope === 'unresolved'),
    excluded = rows.filter((r) => r.scope === 'excluded')
  const absent = s.lots.filter((l) => !included.some((r) => r.lot === l))
  const gaps = []
  for (const r of included) {
    if (r.dispatched)
      gaps.push({
        shipment: r.shipment,
        batch: r.batch,
        record: r.record,
        units: r.dispatched,
        type: 'Dispatch exposure',
        ref: r.dispatchRef,
        taskKey: r.taskKey,
        destination: r.destination,
        next: r.destination
          ? 'Confirm recovery with distribution lead at ' + r.destination
          : 'Identify destination and confirm recovery with distribution lead',
      })
    if (r.unknown)
      gaps.push({
        shipment: r.shipment,
        batch: r.batch,
        record: r.record,
        units: r.unknown,
        type: 'Missing hold evidence',
        ref: null,
        taskKey: r.taskKey,
        destination: r.destination,
        next: 'Obtain quantity-specific hold or dispatch evidence from warehouse lead',
      })
    if (r.task !== 'DONE')
      gaps.push({
        shipment: r.shipment,
        batch: r.batch,
        record: r.record,
        units: null,
        type: r.task === 'OPEN' ? 'Open task' : 'Unverified task',
        ref: r.taskKey,
        taskKey: r.taskKey,
        next: 'Verify linked Jira task status',
      })
  }
  for (const r of unresolved)
    gaps.push({
      shipment: r.shipment,
      batch: r.batch,
      record: r.record,
      units: r.units,
      type: 'Unresolved lot',
      ref: null,
      taskKey: r.taskKey,
      next: 'Verify supplier lot identity before exclusion',
    })
  for (const lot of absent)
    gaps.push({
      shipment: null,
      lot,
      units: null,
      type: 'No matching records',
      ref: null,
      next: 'Reconcile missing supplier lot against the source inventory',
    })
  const total = sum(included, 'units'),
    held = sum(included, 'held'),
    dispatched = sum(included, 'dispatched'),
    unknown = sum(included, 'unknown')
  return {
    rows,
    included,
    unresolved,
    excluded,
    absent,
    gaps,
    total,
    held,
    dispatched,
    unknown,
    unresolvedUnits: sum(unresolved, 'units'),
    excludedUnits: sum(excluded, 'units'),
    done: included.filter((r) => r.task === 'DONE').length,
    count: included.length,
    review: gaps.length > 0 || !included.length,
  }
}
function analyze(input) {
  const doc = normalise(input),
    before = evaluate(doc.baseline),
    after = evaluate(doc.current)
  const added = doc.current.lots.filter((l) => !doc.baseline.lots.includes(l)),
    removed = doc.baseline.lots.filter((l) => !doc.current.lots.includes(l))
  const b = new Map(before.rows.map((r) => [r.shipment, r])),
    c = new Map(after.rows.map((r) => [r.shipment, r]))
  const changed = []
  for (const shipment of new Set([...b.keys(), ...c.keys()])) {
    const x = b.get(shipment),
      y = c.get(shipment)
    if (!x || !y) {
      changed.push({
        shipment,
        change: x ? 'Record removed' : 'New record',
        before: x?.scope || 'absent',
        after: y?.scope || 'absent',
      })
      continue
    }
    if (x.scope !== y.scope)
      changed.push({ shipment, change: 'Scope changed', before: x.scope, after: y.scope })
    if (
      [
        'lot',
        'batch',
        'units',
        'held',
        'dispatched',
        'holdRef',
        'dispatchRef',
        'destination',
        'task',
        'taskKey',
      ].some((k) => x[k] !== y[k])
    )
      changed.push({
        shipment,
        change: 'Record changed',
        before: x.held + ' held / ' + x.dispatched + ' dispatched / ' + x.task,
        after: y.held + ' held / ' + y.dispatched + ' dispatched / ' + y.task,
      })
  }
  // Baseline removal is an explicit review gap even if revised data look complete.
  for (const r of before.included)
    if (!c.has(r.shipment))
      after.gaps.push({
        shipment: r.shipment,
        batch: r.batch,
        record: null,
        units: r.units,
        type: 'Previously in-scope record missing',
        ref: r.holdRef || r.dispatchRef,
        next: 'Reconcile the missing shipment against the original review',
      })
  after.review = after.review || after.gaps.length > 0
  return {
    doc,
    before,
    after,
    added,
    removed,
    changed,
    stale: doc.current.revision !== doc.baseline.revision || changed.length > 0,
    delta: after.total - before.total,
  }
}
function brief(a, taskMode = 'Imported task status') {
  const { doc, before, after, added, removed } = a
  const header = doc.notice + ' • review v' + doc.baseline.revision + ' → v' + doc.current.revision
  const out = [
    header,
    'Disposition: ' +
      (after.review ? 'REVIEW REQUIRED' : 'No gaps in supplied records') +
      (a.stale ? ' | Current records differ from baseline' : ''),
    'Scope: ' +
      doc.current.lots.join(', ') +
      '. Added: ' +
      (added.join(', ') || 'none') +
      '. Removed: ' +
      (removed.join(', ') || 'none') +
      '.',
    'Matched units: ' +
      before.total +
      ' → ' +
      after.total +
      ' (' +
      (a.delta >= 0 ? '+' : '') +
      a.delta +
      '). ' +
      after.held +
      ' hold-recorded; ' +
      after.dispatched +
      ' dispatched; ' +
      after.unknown +
      ' without disposition proof.',
    'Tasks: ' + after.done + '/' + after.count + ' Done. ' + taskMode + '.',
    'Unresolved lot: ' +
      after.unresolvedUnits +
      ' units. Outside current notice: ' +
      after.excludedUnits +
      ' units; exclusion is not clearance.',
    ...after.gaps.map((g) =>
      [
        g.type,
        g.shipment || g.lot,
        g.record ? 'row ' + g.record : null,
        g.units == null ? null : g.units + ' units',
        g.ref ? (g.ref === g.taskKey ? null : 'source ' + g.ref) : 'record missing',
        g.taskKey ? 'task ' + g.taskKey : null,
        g.next,
      ]
        .filter(Boolean)
        .join(' | '),
    ),
    'Synthetic or supplied records only. Quality must independently verify physical containment.',
  ]
  return out.join('\n')
}
function parse(text) {
  assert(typeof text === 'string' && text.length <= 200000, 'Case is too large. Maximum 200 KB.')
  try {
    return normalise(JSON.parse(text))
  } catch (e) {
    throw Error('Invalid case: ' + e.message)
  }
}
function signature(doc) {
  return JSON.stringify(normalise(doc))
}
function requireSameDraft(preview, current) {
  assert(
    preview === current,
    'Evidence changed since preview. Reload, review and prepare a new draft.',
  )
}
module.exports = { analyze, brief, parse, signature, requireSameDraft, normalise, keyPattern }
