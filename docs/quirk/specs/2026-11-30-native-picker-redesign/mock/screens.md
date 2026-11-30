# Screens (mock v1)

## Composer toolbar (`composer`)

Show model, effort and permission mode at a glance and open either picker in one click.

| Kind          | Name                                 | Notes                                                                |
| ------------- | ------------------------------------ | -------------------------------------------------------------------- |
| state         | default                              | default                                                              |
| state         | narrow                               |                                                                      |
| state         | full-access                          |                                                                      |
| state         | plan                                 |                                                                      |
| skipped state | empty                                | the chips render only when the agent reports at least one option     |
| skipped state | loading                              | the first frame shows catalog defaults, so there is no spinner state |
| element       | Model and effort chip (`model-chip`) | Button (ghost, xs) + PopoverTrigger                                  |
| element       | Permission mode chip (`mode-chip`)   | Button (ghost, xs) + PopoverTrigger                                  |
| element       | Attach button (`attach`)             | AttachButton                                                         |
| element       | Send button (`send`)                 | SendButton                                                           |

## Model popover (`model-popover`)

Pick the model, effort and agent extras without scrolling.

| Kind          | Name                                                 | Notes                                                                                             |
| ------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| state         | default                                              | default                                                                                           |
| state         | more-expanded                                        |                                                                                                   |
| state         | older-promoted                                       |                                                                                                   |
| state         | switch-notice                                        |                                                                                                   |
| state         | locked                                               |                                                                                                   |
| state         | unconfirmed                                          |                                                                                                   |
| state         | terminal-chat                                        |                                                                                                   |
| skipped state | error                                                | a rejected write shows as the switch notice or the unconfirmed caption, not a separate error view |
| element       | Top model list (`model-list`)                        | PopoverContent + role=radiogroup rows                                                             |
| element       | More models row (`more-models`)                      | Collapsible                                                                                       |
| element       | Effort segmented control (`effort`)                  | ToggleGroup                                                                                       |
| element       | Fast mode switch (`fast`)                            | Switch                                                                                            |
| element       | Effort changed notice (`switch-notice`)              | gap                                                                                               |
| element       | Locked reason caption (`locked-caption`)             | gap                                                                                               |
| element       | Unconfirmed caption (`unconfirmed-caption`)          | gap                                                                                               |
| element       | Agent command rows (terminal chats) (`command-rows`) | PopoverContent action rows                                                                        |

## Mode popover (`mode-popover`)

Pick the permission mode, including Plan, least to most access.

| Kind          | Name                                          | Notes                                                  |
| ------------- | --------------------------------------------- | ------------------------------------------------------ |
| state         | default                                       | default                                                |
| state         | codex                                         |                                                        |
| state         | locked                                        |                                                        |
| skipped state | empty                                         | the mode chip is hidden when the agent offers no modes |
| element       | Mode rows (icon and name) (`mode-list`)       | PopoverContent + role=radiogroup rows                  |
| element       | Full access row (`full-access-row`)           | gap                                                    |
| element       | Locked reason caption (`mode-locked-caption`) | gap                                                    |

## Mobile composer and drawers (`mobile`)

The same two-control split on the phone, using the bottom drawer.

| Kind          | Name                                   | Notes                                      |
| ------------- | -------------------------------------- | ------------------------------------------ |
| state         | default                                | default                                    |
| state         | model-drawer                           |                                            |
| state         | mode-drawer                            |                                            |
| skipped state | error                                  | same captions as desktop inside the drawer |
| element       | Model and effort pill (`m-model-pill`) | ModelPill                                  |
| element       | Mode pill (`m-mode-pill`)              | gap                                        |
| element       | Model drawer (`m-model-drawer`)        | BottomDrawer                               |
| element       | Effort segments (`m-effort`)           | SessionOptionSegments                      |
| element       | Mode drawer (`m-mode-drawer`)          | BottomDrawer                               |

## Gaps

- Model popover / Effort changed notice (`switch-notice`)
- Model popover / Locked reason caption (`locked-caption`)
- Model popover / Unconfirmed caption (`unconfirmed-caption`)
- Mode popover / Full access row (`full-access-row`)
- Mode popover / Locked reason caption (`mode-locked-caption`)
- Mobile composer and drawers / Mode pill (`m-mode-pill`)
