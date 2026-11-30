# Screens (mock v1)

## Issues page, list (`issues-list`)

The main home: a project's issues grouped by status, with built-in and saved views in a sidebar and a triage count on the nav.

| Kind    | Name                                                                    | Notes                      |
| ------- | ----------------------------------------------------------------------- | -------------------------- |
| state   | default                                                                 | default                    |
| state   | empty                                                                   |                            |
| state   | loading                                                                 |                            |
| state   | error                                                                   |                            |
| element | Issues nav item with triage count (`nav-issues`)                        | SidebarNav item + Badge    |
| element | Built-in and saved views (`views`)                                      | SidebarNav-style list rows |
| element | Save current filters as a view (`save-view`)                            | Button                     |
| element | Filter chips (kind, priority, label, filed by, worktree) (`filter-bar`) | DropdownMenu + Badge       |
| element | List / Board toggle (`view-toggle`)                                     | ToggleGroup                |
| element | New issue button (`new-issue`)                                          | Button                     |
| element | Collapsible status group header (`status-group`)                        | Collapsible                |
| element | Dense issue row (`row`)                                                 | gap                        |
| element | Agent working / PR open marker (`live-marker`)                          | gap                        |
| element | Project / group scope switcher (`group-scope`)                          | Select                     |
| element | Empty state (`empty-cta`)                                               | gap                        |
| element | Host unreachable error with retry (`error-retry`)                       | Button                     |

## Issue open in side pane (`issue-detail`)

Read and edit one issue in place without leaving the list: description, activity with comments, and a properties rail.

| Kind    | Name                                                    | Notes             |
| ------- | ------------------------------------------------------- | ----------------- |
| state   | default                                                 | default           |
| state   | conflict                                                |                   |
| element | Editable title (`pane-title`)                           | Input             |
| element | Editable description (`pane-desc`)                      | Textarea          |
| element | Activity feed (comments and changes) (`activity`)       | gap               |
| element | Comment box (`comment-box`)                             | Textarea          |
| element | Status property (`prop-status`)                         | Select            |
| element | Priority property (`prop-priority`)                     | Select            |
| element | Kind property (`prop-kind`)                             | Select            |
| element | Labels (`prop-labels`)                                  | Popover + Command |
| element | Code location (opens file) (`prop-location`)            | gap               |
| element | Relations (duplicate, related, blocks) (`prop-links`)   | gap               |
| element | Linked work: worktree, branch, PR, checks (`prop-work`) | gap               |
| element | Filed by, with session link (`prop-filed`)              | gap               |
| element | Start work button (`start-work`)                        | Button            |
| element | Expand to full page (`expand`)                          | Button            |
| element | Concurrent edit: pick a value (`conflict-pick`)         | gap               |

## Issues page, board (`issues-board`)

The same issues as columns per status; dragging a card changes its status.

| Kind          | Name                                | Notes                             |
| ------------- | ----------------------------------- | --------------------------------- |
| state         | default                             | default                           |
| skipped state | empty                               | same empty state as the list view |
| element       | Status column (`column`)            | gap                               |
| element       | Issue card (`card`)                 | Card                              |
| element       | List / Board toggle (`view-toggle`) | ToggleGroup                       |

## Triage inbox (`triage`)

Make a keep-or-cancel call on agent filings and stale issues one at a time, and glance at what agents changed.

| Kind    | Name                                                              | Notes              |
| ------- | ----------------------------------------------------------------- | ------------------ |
| state   | default                                                           | default            |
| state   | stale                                                             |                    |
| state   | empty                                                             |                    |
| element | Triage queue with count (`queue`)                                 | gap                |
| element | Current issue (`triage-card`)                                     | gap                |
| element | Accept / priority / duplicate / cancel with key hints (`actions`) | Button + kbd chips |
| element | Possible duplicate suggestion (`dup-hint`)                        | gap                |
| element | Changed by agents, with undo (`agent-changes`)                    | gap                |
| element | Stale marker and reason (`stale-tag`)                             | Badge              |
| element | Inbox empty state (`inbox-zero`)                                  | gap                |

## Quick-create (`quick-create`)

File an issue in one line from anywhere, with optional chips and a non-blocking similar-issues hint.

| Kind    | Name                                      | Notes        |
| ------- | ----------------------------------------- | ------------ |
| state   | default                                   | default      |
| state   | similar                                   |              |
| element | Title field (`qc-title`)                  | Input        |
| element | Kind, priority, labels chips (`qc-chips`) | DropdownMenu |
| element | Prefilled location (`qc-location`)        | Badge        |
| element | Optional description (`qc-desc`)          | Textarea     |
| element | Similar issues hint (`qc-similar`)        | gap          |
| element | Create (`qc-submit`)                      | Button       |

## Start work (`start-work`)

Turn an issue into work: a new worktree with an agent, or send it to a chat or worktree that's already open.

| Kind    | Name                                        | Notes    |
| ------- | ------------------------------------------- | -------- |
| state   | default                                     | default  |
| state   | existing                                    |          |
| element | New worktree / existing session (`sw-mode`) | Tabs     |
| element | Worktree name (`sw-name`)                   | Input    |
| element | Agent picker (`sw-agent`)                   | Select   |
| element | Prompt preview (`sw-prompt`)                | Textarea |
| element | Open session list (`sw-session`)            | gap      |
| element | Start (`sw-go`)                             | Button   |

## Decisions (`decisions`)

The project's decision log: ADR-style records with their own statuses, linked to the issues they came from.

| Kind    | Name                                           | Notes   |
| ------- | ---------------------------------------------- | ------- |
| state   | default                                        | default |
| state   | empty                                          |         |
| element | Decision list (`dec-list`)                     | gap     |
| element | Decision status (`dec-status`)                 | Badge   |
| element | Context, decision, consequences (`dec-detail`) | gap     |
| element | Superseded-by link (`dec-supersede`)           | gap     |
| element | New decision (`dec-new`)                       | Button  |

## Right-sidebar Issues panel (`sidebar-panel`)

A compact list of the current project's issues beside your work, built from the same parts as the page.

| Kind    | Name                                                  | Notes       |
| ------- | ----------------------------------------------------- | ----------- |
| state   | default                                               | default     |
| state   | empty                                                 |             |
| element | Issues tab with triage count (`panel-tab`)            | gap         |
| element | This worktree / whole project filter (`panel-filter`) | ToggleGroup |
| element | Compact row (`panel-row`)                             | gap         |
| element | Open in page (`panel-open-page`)                      | Button      |
| element | New issue (`panel-new`)                               | Button      |

## Gaps

- Issues page, list / Dense issue row (`row`)
- Issues page, list / Agent working / PR open marker (`live-marker`)
- Issues page, list / Empty state (`empty-cta`)
- Issue open in side pane / Activity feed (comments and changes) (`activity`)
- Issue open in side pane / Code location (opens file) (`prop-location`)
- Issue open in side pane / Relations (duplicate, related, blocks) (`prop-links`)
- Issue open in side pane / Linked work: worktree, branch, PR, checks (`prop-work`)
- Issue open in side pane / Filed by, with session link (`prop-filed`)
- Issue open in side pane / Concurrent edit: pick a value (`conflict-pick`)
- Issues page, board / Status column (`column`)
- Triage inbox / Triage queue with count (`queue`)
- Triage inbox / Current issue (`triage-card`)
- Triage inbox / Possible duplicate suggestion (`dup-hint`)
- Triage inbox / Changed by agents, with undo (`agent-changes`)
- Triage inbox / Inbox empty state (`inbox-zero`)
- Quick-create / Similar issues hint (`qc-similar`)
- Start work / Open session list (`sw-session`)
- Decisions / Decision list (`dec-list`)
- Decisions / Context, decision, consequences (`dec-detail`)
- Decisions / Superseded-by link (`dec-supersede`)
- Right-sidebar Issues panel / Issues tab with triage count (`panel-tab`)
- Right-sidebar Issues panel / Compact row (`panel-row`)
