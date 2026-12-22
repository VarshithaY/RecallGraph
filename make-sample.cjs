const fs = require('node:fs')
const rows = [
  {
    shipment: 'SHIP-201',
    batch: 'BATCH-81',
    lot: 'AL-240',
    units: 1200,
    held: 1200,
    dispatched: 0,
    holdRef: 'WH-HOLD-201',
    dispatchRef: null,
    task: 'DONE',
    destination: 'NORTH-DC',
  },
  {
    shipment: 'SHIP-202',
    batch: 'BATCH-82',
    lot: 'AL-240',
    units: 800,
    held: 800,
    dispatched: 0,
    holdRef: 'WH-HOLD-202',
    dispatchRef: null,
    task: 'DONE',
    destination: 'EAST-DC',
  },
  {
    shipment: 'SHIP-203',
    batch: 'BATCH-94',
    lot: 'AL-241',
    units: 450,
    held: 0,
    dispatched: 450,
    holdRef: null,
    dispatchRef: 'BOL-203',
    task: 'DONE',
    destination: 'WEST-DC',
  },
  {
    shipment: 'SHIP-204',
    batch: 'BATCH-95',
    lot: 'AL-241',
    units: 320,
    held: 0,
    dispatched: 0,
    holdRef: null,
    dispatchRef: null,
    task: 'DONE',
    destination: 'CENTRAL-DC',
  },
  {
    shipment: 'SHIP-205',
    batch: 'BATCH-96',
    lot: 'AL-242',
    units: 700,
    held: 0,
    dispatched: 700,
    holdRef: null,
    dispatchRef: 'BOL-205',
    task: 'DONE',
    destination: 'SOUTH-DC',
  },
]
const baseline = { revision: 1, lots: ['AL-240'], shipments: rows }
const original = { notice: 'RC-041', baseline, current: baseline }
const revised = {
  notice: 'RC-041',
  baseline,
  current: { revision: 2, lots: ['AL-240', 'AL-241'], shipments: rows },
}
const recovery = JSON.parse(JSON.stringify(revised))
Object.assign(recovery.current.shipments[2], {
  held: 150,
  dispatched: 300,
  holdRef: 'RECOVERY-203',
})
Object.assign(recovery.current.shipments[3], { held: 320, holdRef: 'WH-HOLD-204' })
const resolved = JSON.parse(JSON.stringify(recovery))
Object.assign(resolved.current.shipments[2], {
  held: 450,
  dispatched: 0,
  holdRef: 'RECOVERY-FINAL-203',
  dispatchRef: null,
})
const samples = { original, revised, recovery, resolved }
fs.writeFileSync('sample.json', JSON.stringify(samples, null, 2) + '\n')
for (const [k, v] of Object.entries(samples))
  fs.writeFileSync('jira-' + k + '.json', JSON.stringify(v, null, 2) + '\n')
