# Screens (mock v3)

## Workstream home (`home`)

The entry point to one workstream: sidebar Workstreams section with roll-ups, the orchestrator chat, and a panel of member sessions and context docs.

| Kind          | Name                                                          | Notes                                                                                       |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| state         | default                                                       | default                                                                                     |
| state         | needs-you                                                     |                                                                                             |
| state         | orchestrator-restarting                                       |                                                                                             |
| state         | empty                                                         |                                                                                             |
| skipped state | loading                                                       | workstream records are local state hydrated with the rest of the sidebar; no separate fetch |
| element       | Workstreams sidebar section (`ws-section`)                    | SectionHeader                                                                               |
| element       | Collapsed workstream row with roll-up (`ws-row`)              | gap                                                                                         |
| element       | Member row nested under a workstream (`ws-member-row`)        | item-row                                                                                    |
| element       | New workstream button (`new-ws-btn`)                          | Button                                                                                      |
| element       | Workstream header with ticket link and branch (`home-header`) | gap                                                                                         |
| element       | Orchestrator chat (`orch-chat`)                               | NativeChatView                                                                              |
| element       | Sessions panel with live status (`sessions-panel`)            | right sidebar panel tab (new) + AgentStateDot                                               |
| element       | Todos checklist in the workstream panel (`todos-panel`)       | Checkbox                                                                                    |
| element       | Context docs list (`docs-panel`)                              | right sidebar panel tab (new)                                                               |
| element       | Orchestrator activity entries in the chat (`activity`)        | gap                                                                                         |
| element       | Escalated worker prompt card (`escalation`)                   | AgentQuestionIcon                                                                           |
| element       | Orchestrator restarting banner (`restart-banner`)             | gap                                                                                         |
| element       | Empty-state call to action (`empty-cta`)                      | Button                                                                                      |

## New workstream (`create`)

Start a workstream from a name or a tracker item, choosing the orchestrator agent.

| Kind    | Name                                          | Notes                           |
| ------- | --------------------------------------------- | ------------------------------- |
| state   | default                                       | default                         |
| state   | from-ticket                                   |                                 |
| state   | error                                         |                                 |
| element | Name or ticket input (`name-input`)           | Input                           |
| element | Matched tracker item preview (`ticket-match`) | WorkspaceAttachmentSourceStatus |
| element | Orchestrator agent picker (`agent-select`)    | Select                          |
| element | Create button (`create-btn`)                  | Button                          |
| element | Inline error (`create-error`)                 | gap                             |

## Member workspace (`member`)

A member session opened in its own workspace, with a way back to the workstream.

| Kind          | Name                                                 | Notes                                                                      |
| ------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| state         | default                                              | default                                                                    |
| skipped state | empty                                                | a member always has a session or terminal; it is the normal workspace view |
| element       | Workstream breadcrumb (`breadcrumb`)                 | gap                                                                        |
| element       | Worker session (`member-chat`)                       | NativeChatView                                                             |
| element       | Worker brief shown as first message (`worker-brief`) | CommentMarkdown                                                            |

## Close workstream (`close`)

Review each member's state and choose what to remove before archiving.

| Kind    | Name                                                   | Notes                       |
| ------- | ------------------------------------------------------ | --------------------------- |
| state   | default                                                | default                     |
| state   | unsafe                                                 |                             |
| element | Members with state and remove checkbox (`member-list`) | Checkbox                    |
| element | Unpushed or dirty warning (`unsafe-flag`)              | DeleteWorktreeWarningPanels |
| element | Attached members detach note (`attached-note`)         | gap                         |
| element | Close and archive button (`close-btn`)                 | Button                      |

## Archived workstreams (`archive`)

Search closed workstreams, read their docs, and reopen one.

| Kind    | Name                                    | Notes   |
| ------- | --------------------------------------- | ------- |
| state   | default                                 | default |
| state   | empty                                   |         |
| element | Search archived (`archive-search`)      | Input   |
| element | Archived workstream row (`archive-row`) | gap     |
| element | Reopen (`reopen-btn`)                   | Button  |

## Quirky Mobile (`mobile`)

Workstream list with roll-ups and the orchestrator chat, to unblock from a phone.

| Kind    | Name                                     | Notes   |
| ------- | ---------------------------------------- | ------- |
| state   | default                                  | default |
| state   | chat                                     |         |
| element | Mobile workstream list (`m-list`)        | gap     |
| element | Mobile orchestrator chat (`m-chat`)      | gap     |
| element | Mobile member status strip (`m-members`) | gap     |

## Gaps

- Workstream home / Collapsed workstream row with roll-up (`ws-row`)
- Workstream home / Workstream header with ticket link and branch (`home-header`)
- Workstream home / Orchestrator activity entries in the chat (`activity`)
- Workstream home / Orchestrator restarting banner (`restart-banner`)
- New workstream / Inline error (`create-error`)
- Member workspace / Workstream breadcrumb (`breadcrumb`)
- Close workstream / Attached members detach note (`attached-note`)
- Archived workstreams / Archived workstream row (`archive-row`)
- Quirky Mobile / Mobile workstream list (`m-list`)
- Quirky Mobile / Mobile orchestrator chat (`m-chat`)
- Quirky Mobile / Mobile member status strip (`m-members`)
