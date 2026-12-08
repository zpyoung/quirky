# Screens (mock v2)

## Avatar pane (docked) (`dock`)

The avatar's chat, docked beside whatever you're looking at in any window, with the needs-you badge in the bottom status bar.

| Kind          | Name                                                                      | Notes                                                                                          |
| ------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| state         | default                                                                   | default                                                                                        |
| state         | needs-you                                                                 |                                                                                                |
| state         | refreshed                                                                 |                                                                                                |
| state         | down                                                                      |                                                                                                |
| state         | fallback                                                                  |                                                                                                |
| state         | empty                                                                     |                                                                                                |
| skipped state | loading                                                                   | the pane shows the stored thread at once; a pending turn shows as the composer's working state |
| element       | Avatar icon and needs-you badge in the bottom status bar (`window-count`) | status-bar                                                                                     |
| element       | Pane header (name, engine, usage, rules link) (`pane-header`)             | gap                                                                                            |
| element       | Usage readout (`usage`)                                                   | gap                                                                                            |
| element       | Day divider with recap (`day-divider`)                                    | gap                                                                                            |
| element       | Avatar message (`avatar-msg`)                                             | NativeChatView                                                                                 |
| element       | Action row (what it started, steered or stopped) (`action-row`)           | WorkstreamActivityRow                                                                          |
| element       | Relayed/stale claim marker (`relayed-marker`)                             | Badge                                                                                          |
| element       | Batch of decisions that need you (`batch-card`)                           | WorkstreamDecisionBatchRow                                                                     |
| element       | Suggested standing rule (`rule-suggestion`)                               | NativeChatQuestionCard                                                                         |
| element       | New rule with scope chip (`rule-confirm`)                                 | gap                                                                                            |
| element       | Avatar refreshed divider (`refreshed-divider`)                            | Separator                                                                                      |
| element       | Avatar isn't running banner (`down-banner`)                               | LiaisonDownBanner                                                                              |
| element       | Switched to fallback account notice (`fallback-notice`)                   | NativeChatComposerNotices                                                                      |
| element       | Screen context sent with the next message (`context-chip`)                | gap                                                                                            |
| element       | Composer (`composer`)                                                     | NativeChatView                                                                                 |

## Floor item detail (`approval`)

Show one thing on the floor with the requester's original words, the avatar's summary and the choices.

| Kind          | Name                                              | Notes                                             |
| ------------- | ------------------------------------------------- | ------------------------------------------------- |
| state         | default                                           | default                                           |
| skipped state | empty                                             | only opened from an existing item                 |
| skipped state | error                                             | a failed answer shows inline in the chat as today |
| element       | Why it reached you (floor reason) (`floor-badge`) | Badge                                             |
| element       | Requester's original words (`original-words`)     | DecisionDetailSheet                               |
| element       | Avatar's summary (`avatar-summary`)               | DecisionDetailSheet                               |
| element       | Choices (`choices`)                               | Button                                            |

## Rules (`rules`)

See every standing rule in force, its scope, where it came from, and remove it.

| Kind          | Name                                                       | Notes                               |
| ------------- | ---------------------------------------------------------- | ----------------------------------- |
| state         | default                                                    | default                             |
| state         | empty                                                      |                                     |
| skipped state | error                                                      | rules are read from the local store |
| element       | Rule row (`rule-row`)                                      | StandingRulesSheet                  |
| element       | Scope chip (`scope-chip`)                                  | gap                                 |
| element       | Enforced by Quirky vs shown to the avatar (`enforced-tag`) | Badge                               |
| element       | Remove (`remove`)                                          | Button                              |
| element       | Fixed floor (`floor-list`)                                 | StandingRulesSheet                  |

## Phone: Avatar tab (`phone`)

The avatar as the first tab of Quirky Mobile: the same thread, with things that need you one card at a time.

| Kind          | Name                                         | Notes                                    |
| ------------- | -------------------------------------------- | ---------------------------------------- |
| state         | default                                      | default                                  |
| state         | needs-you                                    |                                          |
| state         | down                                         |                                          |
| skipped state | empty                                        | same greeting as the desktop empty state |
| element       | Tab bar with Avatar first (`tab-bar`)        | gap                                      |
| element       | Thread (`phone-thread`)                      | gap                                      |
| element       | One decision card at a time (`phone-card`)   | gap                                      |
| element       | Avatar isn't running banner (`phone-banner`) | gap                                      |
| element       | Screen context on the phone (`context-chip`) | gap                                      |

## Gaps

- Avatar pane (docked) / Pane header (name, engine, usage, rules link) (`pane-header`)
- Avatar pane (docked) / Usage readout (`usage`)
- Avatar pane (docked) / Day divider with recap (`day-divider`)
- Avatar pane (docked) / New rule with scope chip (`rule-confirm`)
- Avatar pane (docked) / Screen context sent with the next message (`context-chip`)
- Rules / Scope chip (`scope-chip`)
- Phone: Avatar tab / Tab bar with Avatar first (`tab-bar`)
- Phone: Avatar tab / Thread (`phone-thread`)
- Phone: Avatar tab / One decision card at a time (`phone-card`)
- Phone: Avatar tab / Avatar isn't running banner (`phone-banner`)
- Phone: Avatar tab / Screen context on the phone (`context-chip`)
