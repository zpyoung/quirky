# Screens (mock v1)

## Composer harness picker (`composer-picker`)

Switch harness and model from the composer, or with /switch.

| Kind          | Name                                                    | Notes                                                                                 |
| ------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| state         | closed                                                  | default                                                                               |
| state         | open                                                    |                                                                                       |
| state         | unavailable                                             |                                                                                       |
| state         | slash-command                                           |                                                                                       |
| skipped state | loading                                                 | the harness list comes from agentSession.agents, already loaded for the new-chat menu |
| skipped state | empty                                                   | a chat always has its current harness; a host with one harness shows no harness list  |
| element       | Harness and model chip (`settings-chip`)                | SettingsChip                                                                          |
| element       | Harness list (`harness-list`)                           | SettingsChip                                                                          |
| element       | Model list for a harness (`model-list`)                 | SettingsChip                                                                          |
| element       | Remembered model hint (`remembered-model`)              | gap                                                                                   |
| element       | Unavailable harness with reason (`harness-unavailable`) | Tooltip                                                                               |
| element       | /switch suggestion (`switch-suggestion`)                | SuggestionList                                                                        |

## Switch confirm (`switch-confirm`)

Ask once when a switch would interrupt work.

| Kind          | Name                                           | Notes                                                                          |
| ------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| state         | mid-turn                                       | default                                                                        |
| state         | background                                     |                                                                                |
| state         | pending                                        |                                                                                |
| skipped state | error                                          | a failed switch shows as an error row in the transcript, see Chat after switch |
| element       | Confirm dialog (`confirm-dialog`)              | Dialog                                                                         |
| element       | What will stop (`running-list`)                | gap                                                                            |
| element       | Pending approval carried over (`pending-item`) | AskRow                                                                         |
| element       | Stop and switch (`stop-switch-btn`)            | Button                                                                         |
| element       | Cancel (`cancel-btn`)                          | Button                                                                         |

## Chat after a switch (`chat-after-switch`)

One continuous transcript with a switch row, then the new harness answering.

| Kind    | Name                                             | Notes       |
| ------- | ------------------------------------------------ | ----------- |
| state   | collapsed                                        | default     |
| state   | expanded                                         |             |
| state   | switched-back                                    |             |
| state   | trimmed                                          |             |
| state   | failed                                           |             |
| element | Header agent and model (`header-agent`)          | ChatHeader  |
| element | Tokens, context and cache timer (`usage-meter`)  | ChatHeader  |
| element | Switch row (`switch-row`)                        | gap         |
| element | Permission or mode change note (`settings-note`) | gap         |
| element | Exact handoff text (`handoff-body`)              | Collapsible |
| element | Pinned plan and todos (`pinned-plan`)            | PlanChip    |
| element | Omitted turns marker (`trim-marker`)             | gap         |
| element | First reply from the new harness (`first-reply`) | Turn        |
| element | Switch failed row (`switch-error`)               | ErrorRow    |

## Rewind or fork before the switch (`rewind-across`)

Rewind or fork from a turn another harness made.

| Kind          | Name                                                              | Notes                                       |
| ------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| state         | actions                                                           | default                                     |
| state         | confirm                                                           |                                             |
| skipped state | empty                                                             | the actions only appear on an existing turn |
| element       | Turn actions menu (`turn-actions`)                                | DropdownMenu                                |
| element       | Which harness made this turn (`harness-badge`)                    | Badge                                       |
| element       | Rewind confirm (`rewind-confirm`)                                 | Dialog                                      |
| element       | Fresh-session note for harnesses without rewind (`fidelity-note`) | gap                                         |

## Phone (`phone`)

The same switch on mobile, against the paired host.

| Kind    | Name                                       | Notes   |
| ------- | ------------------------------------------ | ------- |
| state   | picker                                     | default |
| state   | older-host                                 |         |
| element | Harness chip (`phone-chip`)                | gap     |
| element | Harness and model sheet (`phone-sheet`)    | gap     |
| element | Host too old to switch (`older-host-note`) | gap     |

## Gaps

- Composer harness picker / Remembered model hint (`remembered-model`)
- Switch confirm / What will stop (`running-list`)
- Chat after a switch / Switch row (`switch-row`)
- Chat after a switch / Permission or mode change note (`settings-note`)
- Chat after a switch / Omitted turns marker (`trim-marker`)
- Rewind or fork before the switch / Fresh-session note for harnesses without rewind (`fidelity-note`)
- Phone / Harness chip (`phone-chip`)
- Phone / Harness and model sheet (`phone-sheet`)
- Phone / Host too old to switch (`older-host-note`)
