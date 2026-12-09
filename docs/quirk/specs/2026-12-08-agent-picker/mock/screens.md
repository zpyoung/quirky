# Screens (mock v1)

## Launch picker (workspace composer) (`picker`)

Pick an agent or Chat, then its model, effort, Fast and mode, and launch. The same popover opens from every surface.

| Kind    | Name                                                       | Notes                        |
| ------- | ---------------------------------------------------------- | ---------------------------- |
| state   | default                                                    | default                      |
| state   | chat                                                       |                              |
| state   | search                                                     |                              |
| state   | more-models                                                |                              |
| state   | carry-notice                                               |                              |
| state   | loading                                                    |                              |
| state   | no-ready                                                   |                              |
| state   | old-host                                                   |                              |
| element | Closed trigger (Agent · Model · Effort · Fast) (`trigger`) | Button (outline) + AgentIcon |
| element | Agent rail (`rail`)                                        | gap                          |
| element | Chat tile (`rail-chat`)                                    | ChatProviderIcon             |
| element | Agent tile (`rail-tile`)                                   | AgentIcon                    |
| element | Blank Terminal tile (`rail-blank`)                         | AgentIcon                    |
| element | Search models and agents (`search`)                        | CommandInput                 |
| element | Refresh models (`refresh`)                                 | Button (icon)                |
| element | Refreshing note (`refreshing`)                             | PickerCaption                |
| element | Model list (newest per family) (`model-list`)              | PickerOptionRow              |
| element | More models row (`more-models`)                            | Collapsible                  |
| element | Effort segments with default outline (`effort`)            | ToggleGroup                  |
| element | Fast toggle at end of effort row (`fast`)                  | Toggle                       |
| element | Effort carry-over notice (`carry-notice`)                  | picker-notice                |
| element | Mode row (`mode`)                                          | gap                          |
| element | Save as Claude's default (`save-default`)                  | Button (link)                |
| element | Chat engine choice (`engine`)                              | gap                          |
| element | Install or sign-in offer (`install-offer`)                 | gap                          |
| element | Older host caption (`old-host-caption`)                    | PickerCaption                |
| element | Done (Enter) (`done`)                                      | Button                       |

## Set as default (right-click a tile) (`default-menu`)

Make an agent the default from the rail.

| Kind    | Name                                      | Notes       |
| ------- | ----------------------------------------- | ----------- |
| state   | default                                   | default     |
| element | Set as default menu (`context-menu`)      | ContextMenu |
| element | Default marker on tile (`default-marker`) | gap         |

## Closed triggers across surfaces (`triggers`)

Show how the trigger reads on wide and narrow surfaces and with defaults.

| Kind    | Name                                            | Notes            |
| ------- | ----------------------------------------------- | ---------------- |
| state   | default                                         | default          |
| element | Workspace composer trigger (`trigger-composer`) | Button (outline) |
| element | Loop sidebar trigger (narrow) (`trigger-loop`)  | Button (outline) |
| element | Quick command trigger (`trigger-quick`)         | Button (outline) |
| element | Full summary tooltip (`trigger-tooltip`)        | Tooltip          |

## Source Control text generation (`sc-text`)

Pick the agent, model and effort for commit messages, PR descriptions and branch names. No Chat tile and no mode.

| Kind    | Name                                 | Notes           |
| ------- | ------------------------------------ | --------------- |
| state   | default                              | default         |
| element | Text-generation picker (`sc-picker`) | gap             |
| element | Default model row (`sc-default-row`) | PickerOptionRow |
| element | Custom command choice (`sc-custom`)  | gap             |

## Automation with a saved model that's gone (`automation`)

An automation keeps its saved model and warns that the agent no longer lists it.

| Kind    | Name                                       | Notes            |
| ------- | ------------------------------------------ | ---------------- |
| state   | default                                    | default          |
| element | Automation agent trigger (`auto-trigger`)  | Button (outline) |
| element | No longer listed warning (`stale-warning`) | PickerCaption    |

## Settings → Agents defaults (`settings-agents`)

Set each agent's default model and effort, which every launch's Default resolves to.

| Kind    | Name                                             | Notes   |
| ------- | ------------------------------------------------ | ------- |
| state   | default                                          | default |
| element | Agent row (`agent-row`)                          | gap     |
| element | Default model and effort (`agent-default-model`) | gap     |

## Phone agent launch (`phone`)

Launching an agent from the phone gains one model and effort row that opens the existing drawer.

| Kind    | Name                                     | Notes                                |
| ------- | ---------------------------------------- | ------------------------------------ |
| state   | default                                  | default                              |
| state   | drawer                                   |                                      |
| state   | old-host                                 |                                      |
| element | Model and effort row (`phone-row`)       | gap                                  |
| element | Model and effort drawer (`phone-drawer`) | MobileNativeChatSessionOptionPickers |

## Gaps

- Launch picker (workspace composer) / Agent rail (`rail`)
- Launch picker (workspace composer) / Mode row (`mode`)
- Launch picker (workspace composer) / Chat engine choice (`engine`)
- Launch picker (workspace composer) / Install or sign-in offer (`install-offer`)
- Set as default (right-click a tile) / Default marker on tile (`default-marker`)
- Source Control text generation / Text-generation picker (`sc-picker`)
- Source Control text generation / Custom command choice (`sc-custom`)
- Settings → Agents defaults / Agent row (`agent-row`)
- Settings → Agents defaults / Default model and effort (`agent-default-model`)
- Phone agent launch / Model and effort row (`phone-row`)
