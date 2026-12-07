# Screens (mock v1)

## Native chat with consults (`chat-consult`)

The lead's chat showing a lead-started consult, an @@ consult, fan-out replies, an Open disagreement marker and the consult-budget ask.

| Kind          | Name                                                            | Notes                                                     |
| ------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| state         | default                                                         | default                                                   |
| state         | loading                                                         |                                                           |
| state         | error                                                           |                                                           |
| state         | budget                                                          |                                                           |
| skipped state | empty                                                           | a chat with no consults is today's native chat, unchanged |
| element       | Peer reply card (`peer-card`)                                   | Card                                                      |
| element       | Card header: peer, who asked, open session (`peer-card-header`) | gap                                                       |
| element       | Open session link (`open-session`)                              | Button                                                    |
| element       | Stacked fan-out cards (`fanout-stack`)                          | Card                                                      |
| element       | Lead's accept/reject reply (`lead-response`)                    | Prose                                                     |
| element       | Open disagreement marker (`open-marker`)                        | gap                                                       |
| element       | Peer replying, with Stop (`peer-running`)                       | Activity                                                  |
| element       | Failed card with Retry (`peer-failed`)                          | ErrorRow                                                  |
| element       | Incomplete partial reply (`peer-partial`)                       | Card                                                      |
| element       | Peer changed files warning (`readonly-warning`)                 | ErrorRow                                                  |
| element       | Lead asks to exceed consult budget (`budget-ask`)               | AskRow                                                    |
| element       | Composer (`composer`)                                           | Composer                                                  |

## @@ peer picker in the composer (`mention-picker`)

Typing @@ lists saved peers and ad hoc harness/model options available on the chat's host.

| Kind          | Name                                              | Notes                                                                                            |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| state         | default                                           | default                                                                                          |
| state         | empty                                             |                                                                                                  |
| state         | unavailable                                       |                                                                                                  |
| skipped state | loading                                           | saved peers are local settings; ad hoc model lists reuse the model picker's existing loading row |
| element       | Peer suggestion list (`peer-suggestions`)         | SuggestionList                                                                                   |
| element       | Ad hoc harness/model row (`adhoc-row`)            | SuggestionList                                                                                   |
| element       | Peer unavailable on this host (`unavailable-row`) | SuggestionList                                                                                   |
| element       | No saved peers hint (`empty-hint`)                | gap                                                                                              |

## Debate in the chat (`debate`)

A bounded debate between the chat's agent and one peer, from /debate to a peer-checked summary.

| Kind          | Name                                               | Notes                                                                                            |
| ------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| state         | default                                            | default                                                                                          |
| state         | running                                            |                                                                                                  |
| state         | done                                               |                                                                                                  |
| skipped state | error                                              | a failed debate turn uses the chat-consult failed card, and the debate pauses with Retry or Stop |
| element       | /debate command with hint (`debate-slash`)         | SuggestionList                                                                                   |
| element       | Debate button (desktop) (`debate-button`)          | Button                                                                                           |
| element       | Debate sheet: peer, rounds, topic (`debate-sheet`) | Sheet                                                                                            |
| element       | Round marker (`round-marker`)                      | gap                                                                                              |
| element       | Stop and +1 round (`debate-controls`)              | Button                                                                                           |
| element       | Your mid-debate message (`interjection`)           | Prose                                                                                            |
| element       | Third-peer consult mid-debate (`third-peer`)       | Card                                                                                             |
| element       | Closing summary (`closing-summary`)                | Prose                                                                                            |
| element       | Peer confirms or corrects summary (`peer-check`)   | Card                                                                                             |
| element       | Save as decision (`save-decision`)                 | Button                                                                                           |

## Peer session tab (`peer-session-tab`)

The peer's own native chat tab, opened from a card, showing what it was asked and what it read. Closing it hides the tab; Start fresh ends the session.

| Kind          | Name                                           | Notes                                          |
| ------------- | ---------------------------------------------- | ---------------------------------------------- |
| state         | default                                        | default                                        |
| state         | closed                                         |                                                |
| skipped state | empty                                          | the tab only exists once a consult has started |
| element       | Peer tab next to the lead chat (`peer-tab`)    | Tabs                                           |
| element       | Read-only peer banner (`peer-banner`)          | NativeChatComposerNotices                      |
| element       | Peer's own transcript (`peer-transcript`)      | ChatTurnList                                   |
| element       | Peer tab footer note (`peer-composer`)         | NativeChatComposerNotices (no composer)        |
| element       | Exact model and harness version (`provenance`) | Tooltip                                        |

## Settings: Peers (`peers-settings`)

Save named peers (harness, model, effort) and set the lead's consult budget.

| Kind          | Name                                            | Notes                                                                                                   |
| ------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| state         | default                                         | default                                                                                                 |
| state         | empty                                           |                                                                                                         |
| state         | add-peer                                        |                                                                                                         |
| skipped state | error                                           | a peer whose harness isn't installed is shown inline in the default list, not as a separate error state |
| element       | Saved peers list (`peer-list`)                  | gap                                                                                                     |
| element       | Not installed on this host (`peer-unavailable`) | Badge                                                                                                   |
| element       | Add peer (`add-peer`)                           | Button                                                                                                  |
| element       | Add peer dialog (`add-peer-dialog`)             | Dialog                                                                                                  |
| element       | Consults per message (`consult-budget`)         | Input                                                                                                   |
| element       | Default debate rounds (`debate-default-rounds`) | Input                                                                                                   |

## Gaps

- Native chat with consults / Card header: peer, who asked, open session (`peer-card-header`)
- Native chat with consults / Open disagreement marker (`open-marker`)
- @@ peer picker in the composer / No saved peers hint (`empty-hint`)
- Debate in the chat / Round marker (`round-marker`)
- Settings: Peers / Saved peers list (`peer-list`)
