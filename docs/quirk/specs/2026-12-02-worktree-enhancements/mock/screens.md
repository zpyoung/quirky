# Screens (mock v3)

## Workspaces sidebar, All (`sidebar`)

Today's card list with view tabs, tag chips, state shapes, tinted folded counts and the cleanup footer.

| Kind          | Name                                                       | Notes                                                                            |
| ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| state         | default                                                    | default                                                                          |
| state         | filtered                                                   |                                                                                  |
| state         | selected                                                   |                                                                                  |
| skipped state | empty                                                      | unchanged: today's No projects empty state stays                                 |
| skipped state | loading                                                    | unchanged: today's list loading and host-connecting fallbacks stay               |
| skipped state | error                                                      | unchanged: host disconnects are handled by today's SSH chip and fallback listing |
| element       | View tab strip (`view-strip`)                              | Tabs                                                                             |
| element       | All tab (`view-tab-all`)                                   | Tabs                                                                             |
| element       | Needs you tab and count (`view-tab-needs-you`)             | Tabs                                                                             |
| element       | Saved view tab (starred) (`view-tab-saved`)                | Tabs                                                                             |
| element       | More views chevron (`view-overflow`)                       | DropdownMenu                                                                     |
| element       | Display menu button (`display-btn`)                        | DropdownMenu                                                                     |
| element       | Filter menu button (`filter-btn`)                          | DropdownMenu                                                                     |
| element       | Project group header with attention count (`group-header`) | gap                                                                              |
| element       | Worktree card (`card`)                                     | WorktreeCard                                                                     |
| element       | State shape in the status slot (`state-mark`)              | WorktreeCardStatusSlot                                                           |
| element       | Tag chip on the title line (`tag-chip`)                    | gap                                                                              |
| element       | +N tag overflow (`tag-overflow`)                           | gap                                                                              |
| element       | Folded children count, tinted (`children-chip`)            | gap                                                                              |
| element       | Filter line with hidden count (`filter-line`)              | gap                                                                              |
| element       | N hidden: archived · Show (`hidden-note`)                  | gap                                                                              |
| element       | Bulk bar (`bulk-bar`)                                      | gap                                                                              |
| element       | Cleanup footer line (`cleanup-footer`)                     | gap                                                                              |

## Needs you view (`needs-you`)

Worktrees waiting on you, unread, or with failing checks, across projects and hosts.

| Kind    | Name                                                       | Notes        |
| ------- | ---------------------------------------------------------- | ------------ |
| state   | default                                                    | default      |
| state   | empty                                                      |              |
| element | Needs you tab (active) (`view-tab-needs-you`)              | Tabs         |
| element | Why it's here (waiting, unread, checks failing) (`reason`) | Badge        |
| element | Worktree card (`card`)                                     | WorktreeCard |
| element | Nothing needs you · Show all (`empty-state`)               | gap          |

## Saved view with unsaved changes (`saved-view`)

A starred view after a filter tweak: dot on the tab and Save, Save as new, Revert.

| Kind    | Name                                                     | Notes   |
| ------- | -------------------------------------------------------- | ------- |
| state   | default                                                  | default |
| state   | changed                                                  |         |
| element | Saved view tab with dot (`view-tab-saved`)               | Tabs    |
| element | Changed line: Save, Save as new, Revert (`changed-line`) | gap     |
| element | Save view dialog (`save-dialog`)                         | Dialog  |

## Display and Filter menus (`menus`)

Today's single options menu split in two.

| Kind    | Name                                           | Notes           |
| ------- | ---------------------------------------------- | --------------- |
| state   | display                                        | default         |
| state   | filter                                         |                 |
| element | Display menu (`display-menu`)                  | DropdownMenu    |
| element | Group by (adds Tag) (`group-by`)               | DropdownMenu    |
| element | Save as view… (`save-as-view`)                 | DropdownMenu    |
| element | Card layout: Auto (`layout-auto`)              | DropdownMenu    |
| element | Filter menu (`filter-menu`)                    | DropdownMenu    |
| element | Tags filter list (`filter-tags`)               | Checkbox        |
| element | Hide toggles (incl. archived) (`hide-toggles`) | FilterToggleRow |
| element | Clear filters · Esc (`clear-filters`)          | Button          |

## Card menu, Tags popover and hover details (`card-actions`)

Tagging and archiving a worktree, and seeing everything about it on hover.

| Kind    | Name                                                                              | Notes       |
| ------- | --------------------------------------------------------------------------------- | ----------- |
| state   | menu                                                                              | default     |
| state   | tags                                                                              |             |
| state   | hover                                                                             |             |
| element | Card context menu with Tags… and Archive (`context-menu`)                         | ContextMenu |
| element | Tags popover: search, checkboxes, Create (`tags-popover`)                         | Popover     |
| element | Tag color swatches (8 plus grey) (`swatches`)                                     | gap         |
| element | Hover details with tags, state in words, last activity, port block (`hover-card`) | HoverCard   |

## Sidebar collapsed (`collapsed`)

The Needs you count on the titlebar sidebar toggle.

| Kind    | Name                                         | Notes   |
| ------- | -------------------------------------------- | ------- |
| state   | errored                                      | default |
| state   | waiting                                      |         |
| state   | quiet                                        |         |
| element | Count on the sidebar toggle (`toggle-badge`) | gap     |
| element | Tooltip naming what waits (`toggle-tooltip`) | Tooltip |

## Clean up workspaces (`cleanup`)

Today's dialog opened from the footer, with readable reasons.

| Kind    | Name                                                 | Notes                  |
| ------- | ---------------------------------------------------- | ---------------------- |
| state   | default                                              | default                |
| element | Candidate with a plain-text reason (`candidate-row`) | WorkspaceCleanupDialog |
| element | Delete selected (`delete-selected`)                  | Button                 |

## Phone: workspace list and options (`mobile`)

Tag chips on phone cards, views and a tag filter in the Workspace options sheet.

| Kind    | Name                                                 | Notes          |
| ------- | ---------------------------------------------------- | -------------- |
| state   | list                                                 | default        |
| state   | options                                              |                |
| element | Phone card with tag chips (`phone-card`)             | HostScreen row |
| element | Views in the options sheet (`phone-views`)           | gap            |
| element | Tag filter in the options sheet (`phone-tag-filter`) | gap            |

## Gaps

- Workspaces sidebar, All / Project group header with attention count (`group-header`)
- Workspaces sidebar, All / Tag chip on the title line (`tag-chip`)
- Workspaces sidebar, All / +N tag overflow (`tag-overflow`)
- Workspaces sidebar, All / Folded children count, tinted (`children-chip`)
- Workspaces sidebar, All / Filter line with hidden count (`filter-line`)
- Workspaces sidebar, All / N hidden: archived · Show (`hidden-note`)
- Workspaces sidebar, All / Bulk bar (`bulk-bar`)
- Workspaces sidebar, All / Cleanup footer line (`cleanup-footer`)
- Needs you view / Nothing needs you · Show all (`empty-state`)
- Saved view with unsaved changes / Changed line: Save, Save as new, Revert (`changed-line`)
- Card menu, Tags popover and hover details / Tag color swatches (8 plus grey) (`swatches`)
- Sidebar collapsed / Count on the sidebar toggle (`toggle-badge`)
- Phone: workspace list and options / Views in the options sheet (`phone-views`)
- Phone: workspace list and options / Tag filter in the options sheet (`phone-tag-filter`)
