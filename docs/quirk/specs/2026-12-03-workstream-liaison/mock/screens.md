# Screens (mock v1)

## Workstream dashboard (`dashboard`)

The single entry point to a workstream: talk to the liaison and see decisions, progress, team and delivery at a glance.

| Kind          | Name                                                                | Notes                                                                           |
| ------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| state         | default                                                             | default                                                                         |
| state         | needs-you                                                           |                                                                                 |
| state         | liaison-down                                                        |                                                                                 |
| state         | empty                                                               |                                                                                 |
| skipped state | loading                                                             | workstream records are local state hydrated with the sidebar; no separate fetch |
| element       | Header with ticket, branch and liaison switch (`ws-header`)         | gap                                                                             |
| element       | At-a-glance strip (needs you, working, todos, PRs) (`status-strip`) | gap                                                                             |
| element       | Liaison chat (`liaison-chat`)                                       | NativeChatView                                                                  |
| element       | Batch of decisions waiting on you (`decision-batch`)                | gap                                                                             |
| element       | Answer options for one decision (`batch-answer`)                    | AgentQuestionIcon                                                               |
| element       | Settled-for-you list with Reopen (`settled-feed`)                   | gap                                                                             |
| element       | Standing rules link (`rules-link`)                                  | Button                                                                          |
| element       | Todos and milestones (`progress-card`)                              | WorkstreamTodos                                                                 |
| element       | Orchestrator and workers by repo (`team-card`)                      | gap                                                                             |
| element       | Step into the orchestrator (`step-in`)                              | Button                                                                          |
| element       | Branches, draft PRs and checks per repo (`delivery-card`)           | gap                                                                             |
| element       | Liaison unavailable banner (`liaison-down-banner`)                  | gap                                                                             |
| element       | Empty workstream: liaison greeting (`empty-start`)                  | NativeChatView                                                                  |

## Decision detail (`decision`)

One decision's full record: the orchestrator's request, options, who settled it and on what precedent, and Reopen.

| Kind          | Name                                                          | Notes                                 |
| ------------- | ------------------------------------------------------------- | ------------------------------------- |
| state         | settled-by-liaison                                            | default                               |
| state         | reopened                                                      |                                       |
| state         | floor                                                         |                                       |
| skipped state | empty                                                         | only opened from an existing decision |
| element       | The orchestrator's request with options (`decision-request`)  | gap                                   |
| element       | Who settled it and the precedent used (`decision-settlement`) | gap                                   |
| element       | Reopen (`reopen-btn`)                                         | Button                                |
| element       | Thread of messages on this decision (`decision-thread`)       | gap                                   |
| element       | Why this always comes to you (`floor-reason`)                 | Badge                                 |

## Standing rules (`rules`)

The rules you gave the liaison for this workstream, and the fixed floor it can never settle.

| Kind          | Name                                       | Notes                        |
| ------------- | ------------------------------------------ | ---------------------------- |
| state         | default                                    | default                      |
| state         | empty                                      |                              |
| skipped state | error                                      | rules are local record state |
| element       | Your rules (`rule-list`)                   | gap                          |
| element       | Add a rule (`rule-add`)                    | Input                        |
| element       | Always comes to you (fixed) (`floor-list`) | gap                          |

## Orchestrator (stepped in) (`orchestrator`)

Talk to the orchestrator directly, like a worker; the liaison is told what you said.

| Kind          | Name                                                                | Notes                                          |
| ------------- | ------------------------------------------------------------------- | ---------------------------------------------- |
| state         | default                                                             | default                                        |
| skipped state | empty                                                               | the orchestrator always has its standing brief |
| element       | Breadcrumb back to the dashboard (`orch-breadcrumb`)                | WorkstreamBreadcrumb                           |
| element       | Composer hint: the liaison sees this (`orch-composer-hint`)         | gap                                            |
| element       | Typed protocol message rows in the transcript (`orch-protocol-row`) | gap                                            |

## Quirky Mobile dashboard (`mobile`)

Condensed dashboard: decisions and liaison chat first, progress and team as summaries.

| Kind          | Name                                     | Notes                                   |
| ------------- | ---------------------------------------- | --------------------------------------- |
| state         | default                                  | default                                 |
| state         | needs-you                                |                                         |
| skipped state | empty                                    | workstreams are created on desktop only |
| element       | Compact status summary (`m-summary`)     | gap                                     |
| element       | Decision batch, one per card (`m-batch`) | gap                                     |
| element       | Liaison chat (`m-chat`)                  | gap                                     |

## Gaps

- Workstream dashboard / Header with ticket, branch and liaison switch (`ws-header`)
- Workstream dashboard / At-a-glance strip (needs you, working, todos, PRs) (`status-strip`)
- Workstream dashboard / Batch of decisions waiting on you (`decision-batch`)
- Workstream dashboard / Settled-for-you list with Reopen (`settled-feed`)
- Workstream dashboard / Orchestrator and workers by repo (`team-card`)
- Workstream dashboard / Branches, draft PRs and checks per repo (`delivery-card`)
- Workstream dashboard / Liaison unavailable banner (`liaison-down-banner`)
- Decision detail / The orchestrator's request with options (`decision-request`)
- Decision detail / Who settled it and the precedent used (`decision-settlement`)
- Decision detail / Thread of messages on this decision (`decision-thread`)
- Standing rules / Your rules (`rule-list`)
- Standing rules / Always comes to you (fixed) (`floor-list`)
- Orchestrator (stepped in) / Composer hint: the liaison sees this (`orch-composer-hint`)
- Orchestrator (stepped in) / Typed protocol message rows in the transcript (`orch-protocol-row`)
- Quirky Mobile dashboard / Compact status summary (`m-summary`)
- Quirky Mobile dashboard / Decision batch, one per card (`m-batch`)
- Quirky Mobile dashboard / Liaison chat (`m-chat`)
