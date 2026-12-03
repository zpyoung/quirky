# Screens (mock v1)

## Dashboard tab (`dashboard`)

The workstream's home: the liaison's summary, derived status cards, and a docked composer to talk to the liaison without leaving.

| Kind          | Name                                                                   | Notes                                                                          |
| ------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| state         | default                                                                | default                                                                        |
| state         | needs-you                                                              |                                                                                |
| state         | empty                                                                  |                                                                                |
| state         | liaison-off                                                            |                                                                                |
| state         | liaison-down                                                           |                                                                                |
| skipped state | loading                                                                | the workstream record is already in the renderer store when the row is clicked |
| element       | dashboard row (renamed orchestrator row) (`sidebar.dashboard-row`)     | WorkstreamOrchestratorRow                                                      |
| element       | Row status: needs-you count, spinner or nothing (`sidebar.row-status`) | Badge                                                                          |
| element       | Worker rows (unchanged) (`sidebar.worker-rows`)                        | WorkstreamMemberRow                                                            |
| element       | Header with ticket, branch, liaison switch, rules (`header`)           | DashboardHeader                                                                |
| element       | Dashboard / Liaison / Orchestrator switcher (`switcher`)               | Tabs                                                                           |
| element       | Liaison summary: Where things stand, Next, Risks (`summary`)           | gap                                                                            |
| element       | Summary age stamp (fresh, behind, stale) (`summary.stamp`)             | gap                                                                            |
| element       | Changed-since-you-looked highlight and Mark seen (`summary.changed`)   | gap                                                                            |
| element       | History link (`summary.history`)                                       | Button                                                                         |
| element       | Status strip (`status-strip`)                                          | DashboardStatusStrip                                                           |
| element       | Decisions (`decisions`)                                                | DecisionsCard                                                                  |
| element       | Progress (`progress`)                                                  | ProgressCard                                                                   |
| element       | Team (`team`)                                                          | TeamCard                                                                       |
| element       | Delivery (`delivery`)                                                  | DeliveryCard                                                                   |
| element       | Brief, plan and log links (moved from the right panel) (`docs-links`)  | gap                                                                            |
| element       | Docked 'Ask the liaison' composer (`composer`)                         | gap                                                                            |
| element       | Liaison's latest reply above the composer (`composer.latest-reply`)    | gap                                                                            |
| element       | Liaison isn't running banner (`banner`)                                | LiaisonDownBanner                                                              |
| element       | Escalation cards when the liaison is off or down (`escalations`)       | DecisionsCard                                                                  |
| element       | Turn on liaison in place of the composer (`turn-on`)                   | Button                                                                         |
| element       | Restart liaison in place of the composer (`restart`)                   | Button                                                                         |

## Liaison tab (`liaison`)

The full liaison conversation: directives, summaries of reports, decision batches.

| Kind          | Name                                               | Notes                                                   |
| ------------- | -------------------------------------------------- | ------------------------------------------------------- |
| state         | default                                            | default                                                 |
| state         | liaison-off                                        |                                                         |
| state         | liaison-down                                       |                                                         |
| skipped state | empty                                              | the liaison greets you as soon as the workstream starts |
| element       | Switcher (`switcher`)                              | Tabs                                                    |
| element       | Liaison transcript (`transcript`)                  | ChatSession                                             |
| element       | Decision batch row in the chat (`decision-batch`)  | DecisionsCard                                           |
| element       | Composer (`liaison.composer`)                      | ChatSession                                             |
| element       | The liaison is off, Turn on (`liaison.off-notice`) | gap                                                     |
| element       | Restart liaison (`liaison.restart`)                | Button                                                  |

## Orchestrator tab (`orchestrator`)

Step in and talk to the orchestrator directly; rarely used.

| Kind          | Name                                                                       | Notes                                          |
| ------------- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| state         | default                                                                    | default                                        |
| state         | restarting                                                                 |                                                |
| skipped state | empty                                                                      | the orchestrator always has its brief hand-off |
| element       | Switcher with muted Orchestrator tab and status dot (`switcher`)           | Tabs                                           |
| element       | Protocol rows (directive, report, decision request) (`orch.protocol-rows`) | ChatSession                                    |
| element       | Composer hint: the liaison sees what you say here (`orch.hint`)            | ChatSession                                    |

## Summary history (`summary-history`)

Earlier versions of the liaison's summary, newest first, with what changed in each.

| Kind          | Name                                       | Notes                                                      |
| ------------- | ------------------------------------------ | ---------------------------------------------------------- |
| state         | default                                    | default                                                    |
| skipped state | empty                                      | the History link only appears once a second version exists |
| element       | Version list (`history.list`)              | Sheet                                                      |
| element       | What changed in a version (`history.diff`) | gap                                                        |

## Host without liaison support (`old-host`)

A workstream on a host that predates the liaison keeps today's orchestrator row and chat.

| Kind    | Name                                                      | Notes                     |
| ------- | --------------------------------------------------------- | ------------------------- |
| state   | default                                                   | default                   |
| element | orchestrator row (unchanged) (`sidebar.orchestrator-row`) | WorkstreamOrchestratorRow |

## Quirky Mobile workstream (`mobile`)

The same three tabs on the phone as a segmented control.

| Kind    | Name                                                                 | Notes                     |
| ------- | -------------------------------------------------------------------- | ------------------------- |
| state   | default                                                              | default                   |
| state   | needs-you                                                            |                           |
| element | Dashboard / Liaison / Orchestrator segmented control (`m.segmented`) | MobileSegmentedControl    |
| element | Liaison summary (`m.summary`)                                        | gap                       |
| element | Status summary (`m.status`)                                          | WorkstreamDashboardScreen |
| element | One decision card at a time (`m.decision-card`)                      | WorkstreamDashboardScreen |
| element | Ask the liaison composer (`m.composer`)                              | gap                       |
| element | Liaison chat (`m.chat`)                                              | WorkstreamDashboardScreen |
| element | Orchestrator composer hint (`m.orch-hint`)                           | gap                       |

## Gaps

- Dashboard tab / Liaison summary: Where things stand, Next, Risks (`summary`)
- Dashboard tab / Summary age stamp (fresh, behind, stale) (`summary.stamp`)
- Dashboard tab / Changed-since-you-looked highlight and Mark seen (`summary.changed`)
- Dashboard tab / Brief, plan and log links (moved from the right panel) (`docs-links`)
- Dashboard tab / Docked 'Ask the liaison' composer (`composer`)
- Dashboard tab / Liaison's latest reply above the composer (`composer.latest-reply`)
- Liaison tab / The liaison is off, Turn on (`liaison.off-notice`)
- Summary history / What changed in a version (`history.diff`)
- Quirky Mobile workstream / Liaison summary (`m.summary`)
- Quirky Mobile workstream / Ask the liaison composer (`m.composer`)
- Quirky Mobile workstream / Orchestrator composer hint (`m.orch-hint`)
