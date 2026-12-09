# Screens (mock v2)

## Workspace (`workspace`)

The everyday window: window bar, left stripe (tools, pages, More, account), six slots around the center tabs, right stripe, status bar.

| Kind          | Name                                                                   | Notes                                                                                                                |
| ------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| state         | default                                                                | default                                                                                                              |
| state         | first-launch                                                           |                                                                                                                      |
| state         | folder                                                                 |                                                                                                                      |
| state         | short-window                                                           |                                                                                                                      |
| state         | dragging                                                               |                                                                                                                      |
| state         | empty                                                                  |                                                                                                                      |
| skipped state | loading                                                                | the shell paints from the saved layout before any tool loads; each tool shows its own loading state (see Slot panel) |
| skipped state | error                                                                  | a failure belongs to one tool and shows in its slot (see Slot panel, error)                                          |
| element       | Project switcher (`project-switcher`)                                  | gap                                                                                                                  |
| element       | Worktree switcher (`worktree-switcher`)                                | gap                                                                                                                  |
| element       | New worktree (`new-worktree`)                                          | Button                                                                                                               |
| element       | Back and forward (`back-forward`)                                      | TitlebarLeftControls                                                                                                 |
| element       | New agent (`new-agent`)                                                | QuickLaunchButton                                                                                                    |
| element       | Needs-you count (`needs-you-count`)                                    | NeedsYouTitlebarCount                                                                                                |
| element       | Search ⌘K (`search`)                                                   | Command                                                                                                              |
| element       | Left stripe (`left-stripe`)                                            | AppRail (upstream port)                                                                                              |
| element       | Worktrees icon (`tool-worktrees`)                                      | AppRailButton (upstream port)                                                                                        |
| element       | Needs you icon with badge (`tool-needs-you`)                           | AppRailButton (upstream port)                                                                                        |
| element       | Pages group (`pages-group`)                                            | AppRail (upstream port)                                                                                              |
| element       | More (`more-button`)                                                   | DropdownMenu                                                                                                         |
| element       | More menu (`more-menu`)                                                | gap                                                                                                                  |
| element       | Account button (`account-button`)                                      | AppRailAccountMenu (upstream port)                                                                                   |
| element       | Right-click tool menu (`tool-menu`)                                    | ContextMenu                                                                                                          |
| element       | Left top slot (Worktrees) (`slot-left-top`)                            | WorktreeList                                                                                                         |
| element       | Left bottom slot (Needs you) (`slot-left-bottom`)                      | NeedsYouPanel                                                                                                        |
| element       | Right top slot (Avatar) (`slot-right-top`)                             | AvatarPane                                                                                                           |
| element       | Right bottom slot (Files) (`slot-right-bottom`)                        | FileExplorer                                                                                                         |
| element       | Bottom left slot (Loops), full-width row (`slot-bottom-left`)          | gap                                                                                                                  |
| element       | Bottom right slot (Session info), full-width row (`slot-bottom-right`) | SessionInfoPanel                                                                                                     |
| element       | Slot splitting and resizing (`slot-host`)                              | gap                                                                                                                  |
| element       | Center tabs card (`center-tabs`)                                       | TabGroupPanel                                                                                                        |
| element       | + new tab (`plus-button`)                                              | TabBar                                                                                                               |
| element       | Right stripe (`right-stripe`)                                          | activity-bar-buttons (side position)                                                                                 |
| element       | Bottom-slot icons at the stripe foot (`stripe-foot`)                   | gap                                                                                                                  |
| element       | Status bar (`status-bar`)                                              | StatusBarSurface                                                                                                     |
| element       | Status item popup (`status-popup`)                                     | Popover                                                                                                              |
| element       | Project switcher popup (`project-popup`)                               | gap                                                                                                                  |
| element       | Drop target while dragging (`drop-target`)                             | gap                                                                                                                  |
| element       | Add a project (`empty-cta`)                                            | Button                                                                                                               |

## Rail page: Automations (`automations-page`)

A rail page in the Workbench layout, covering everything between the stripes; Esc, Back or any tool icon returns to work.

| Kind    | Name                                  | Notes                           |
| ------- | ------------------------------------- | ------------------------------- |
| state   | default                               | default                         |
| state   | empty                                 |                                 |
| state   | loading                               |                                 |
| state   | error                                 |                                 |
| element | Header band (`page-header`)           | RailPageHeader (upstream port)  |
| element | Toolbar band (`page-toolbar`)         | RailPageToolbar (upstream port) |
| element | Rows (`page-rows`)                    | RailPage (upstream port)        |
| element | Active page icon (`page-icon-active`) | AppRailButton (upstream port)   |
| element | Empty state (`page-empty`)            | RailPage (upstream port)        |
| element | Error state (`page-error`)            | RailPageNotice (upstream port)  |

## Rail page: Artifacts (`artifacts-page`)

Upstream's Artifacts page for local artifacts: filters, sortable columns, bulk delete.

| Kind    | Name                                  | Notes                                    |
| ------- | ------------------------------------- | ---------------------------------------- |
| state   | default                               | default                                  |
| state   | selection                             |                                          |
| state   | empty                                 |                                          |
| state   | loading                               |                                          |
| state   | error                                 |                                          |
| element | Filter menu (`artifacts-filter`)      | ArtifactListFilterMenu (upstream port)   |
| element | Search (`artifacts-search`)           | Input                                    |
| element | Sortable table (`artifacts-table`)    | ArtifactsPage (upstream port)            |
| element | Selection bar (`artifacts-selection`) | ArtifactListSelectionBar (upstream port) |
| element | Empty state (`artifacts-empty`)       | ArtifactsPage (upstream port)            |

## Issues, opened as a page (`issues-page`)

The Issues tool's 'Open as page' shows the full Issues table as a page. Heimdall works the same way.

| Kind          | Name                          | Notes                                                 |
| ------------- | ----------------------------- | ----------------------------------------------------- |
| state         | default                       | default                                               |
| skipped state | empty                         | same states as today's Issues page (IssuesPageStates) |
| skipped state | error                         | same states as today's Issues page (IssuesPageStates) |
| element       | Back to tool (`issues-back`)  | RailPageHeader (upstream port)                        |
| element       | Issues table (`issues-table`) | IssuesPage                                            |

## Slot panel states (`slot-panel`)

How any tool looks in its slot: header controls on focus or hover, and the shared empty, loading and failure states.

| Kind    | Name                                              | Notes            |
| ------- | ------------------------------------------------- | ---------------- |
| state   | default                                           | default          |
| state   | empty                                             |                  |
| state   | loading                                           |                  |
| state   | error                                             |                  |
| element | Panel header (controls on focus) (`panel-header`) | gap              |
| element | Open as page (`open-as-page`)                     | Button           |
| element | One-line empty state (`panel-empty`)              | IssuesPageStates |
| element | Plugin failed, Reload (`panel-error`)             | gap              |

## Loops tool (`loops-tool`)

The new Loops tool in bottom left: every loop across worktrees with status and iteration count.

| Kind          | Name                        | Notes                                                                                   |
| ------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| state         | default                     | default                                                                                 |
| state         | empty                       |                                                                                         |
| skipped state | error                       | loops are read from the local loops store; a loop's own failure shows as its row status |
| element       | Loop row (`loop-row`)       | loop-status-glyph                                                                       |
| element       | Empty state (`loops-empty`) | gap                                                                                     |

## + menu (`plus-menu`)

Upstream's customizable + menu on the center tab bar; agent rows follow the agent picker design.

| Kind    | Name                         | Notes                                     |
| ------- | ---------------------------- | ----------------------------------------- |
| state   | default                      | default                                   |
| state   | customize                    |                                           |
| element | Icon row (`plus-icon-row`)   | TabBarCreateRow (upstream port)           |
| element | Customize gear (`plus-gear`) | TabBarCreateRowCustomizer (upstream port) |
| element | Agent rows (`plus-agents`)   | QuickLaunchButton                         |

## Gaps

- Workspace / Project switcher (`project-switcher`)
- Workspace / Worktree switcher (`worktree-switcher`)
- Workspace / More menu (`more-menu`)
- Workspace / Bottom left slot (Loops), full-width row (`slot-bottom-left`)
- Workspace / Slot splitting and resizing (`slot-host`)
- Workspace / Bottom-slot icons at the stripe foot (`stripe-foot`)
- Workspace / Project switcher popup (`project-popup`)
- Workspace / Drop target while dragging (`drop-target`)
- Slot panel states / Panel header (controls on focus) (`panel-header`)
- Slot panel states / Plugin failed, Reload (`panel-error`)
- Loops tool / Empty state (`loops-empty`)
