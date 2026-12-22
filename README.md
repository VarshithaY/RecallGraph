# RecallGraph

**Can a supplier recall close when every task says Done?**

In the sample case, all four tasks are complete. Then a supplier adds a lot to the recall. Of the 770 additional units, **450 were dispatched** and **320 lack disposition records**. RecallGraph shows the quality team exactly which shipments need attention and can block the Jira transition to Done.

[Try the demo](#try-the-demo) · [Review the architecture](#how-it-works) · [Run the tests](#verification) · [Inspect the sample case](jira-revised.json)

![Jira review of RC-041 showing 4 completed tasks, 2,770 matched units and two shipment exceptions](docs/review.png)

## Try the demo

Use Node.js 22 and npm. From the repository root, run

```sh
npm ci
npm run build
```

Open **RecallGraph-v3.html** in a browser. The standalone preview uses synthetic data and simulates posting. It needs no Atlassian account.

1. Select **Original review**, then **Prepare review draft**.
2. Select **Expanded notice**. The old draft expires. Check the two findings for SHIP-203 and SHIP-204.
3. Select **Recovery evidence**. A recovery record covers 150 of the 450 dispatched units. The missing evidence for 320 units has also arrived.
4. Select **All holds recorded**. The quantities reconcile. A human review is still required.

| Stage | In scope | Hold recorded | Dispatched | Missing proof |
| --- | ---: | ---: | ---: | ---: |
| [Original review](jira-original.json) | 2,000 | 2,000 | 0 | 0 |
| [Expanded notice](jira-revised.json) | 2,770 | 2,000 | 450 | 320 |
| [Recovery evidence](jira-recovery.json) | 2,770 | 2,470 | 300 | 0 |
| [All holds recorded](jira-resolved.json) | 2,770 | 2,770 | 0 | 0 |

**Try a different case.** Under **Import or edit the case JSON**, change a shipment's hold reference in the current snapshot. Keep the quantities the same. Select **Check edited case** and inspect the evidence changes. The 700 units in SHIP-205 remain outside this notice.

## How it works

![Evidence flows from Jira through the Forge evidence engine into the panel, Rovo and the configured workflow validator](docs/architecture.png)

| Component | Responsibility |
| --- | --- |
| [Evidence engine](src/engine.js) | Validate the two snapshots, compare lots, reconcile quantities and identify exceptions. |
| [Jira issue panel](ui.js) | Show individual shipment records, distinguish imported statuses from live Jira checks and prepare a review draft. |
| [Teamwork Graph](src/graph.cjs) | Discover child work items. A reviewer can explicitly map unambiguous suggestions in the bundled demo. Jira supplies linked task statuses. |
| [Forge backend](src/index.js) | Recheck the draft, post a Jira comment and save an eligible review receipt in Forge KVS. |
| [Recall Investigator](skills/recall-evidence-review/SKILL.md) | Use a read-only Rovo action to explain changes, audit shipments and check claimed references. |

### What permits closure?

An investigation comment can document unresolved findings. Only a review with no outstanding exceptions can produce an approval receipt. On a configured Done transition, the validator rereads the case using the Forge app identity. It requires both a current receipt matching the evidence and a clean evaluation. An unreadable case blocks the transition.

A short-lived per-issue lock limits concurrent posts. The backend checks the latest 100 Jira comments for an existing review marker on retry. Jira comments and KVS writes are separate operations, so a failed receipt write can require a retry.

[Technical architecture and engineering decisions](https://one-atlas-q6j0v.atlassian.net/wiki/external/NDhmYWM1MmQ0NDk1NDZlNThmMjExNzkwM2Y1MTc5ZTM)

## Try it in Jira

Use a test site with the Forge app installed. For a separate development deployment, register your own Forge app before deploying. The [manifest](manifest.yml) identifies the original app. Graph discovery also depends on a persisted query configured for the installation.

1. Create a disposable issue titled **RecallGraph DEMO RC-041** with an empty description.
2. Open **RecallGraph** in the issue. Expand **Load synthetic data into this Jira issue** and select **Expand notice**. These controls write the fixture to Jira.
3. Select **Read current Jira issue**. Verify the two shipment findings. In Recall Investigator, ask “What changed for KAN-2, and which shipments need evidence?” Replace KAN-2 with your issue key.
4. To test enforcement, have a Jira administrator add **RecallGraph evidence closure check** to the relevant Done transition and publish the workflow. Attempt the transition with unresolved findings.
5. Load **All holds recorded**, reread the issue, review the draft and approve it. With all linked tasks complete, retry the transition.

## Verification

```sh
npm test
npm run build
```

The Node suite includes **62 tests** covering reconciliation, stale reviews, linked tasks, Graph pagination, Rovo claims, concurrency and failure recovery. Jira and Forge calls are mocked in these tests. See the [concurrency](test/concurrency.test.cjs) and [recovery](test/recovery.test.cjs) scenarios.

For the optional desktop and mobile browser walkthrough, install Python Playwright and Chromium in a virtual environment, then run

```sh
python -m pip install playwright
python -m playwright install chromium
python test/browser_check.py
```

## Limits of the demo

- The supplied cases use synthetic shipment records. The app reads the issue description and checks explicitly linked Jira tasks. Warehouse and carrier systems are outside this demo.
- Each snapshot supports up to 500 shipments. The parser also limits the full case to 200,000 characters.
- The panel asks for quality review. The app does not independently enforce membership in a Quality Lead role. Configure access and workflow permissions in Jira.
- The validator applies only to configured transitions. A current review records a decision about the supplied evidence. Quality teams must independently verify physical containment before release.
