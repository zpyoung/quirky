# Screens (mock v1)

## Desktop transcript (`desktop-transcript`)

Read a session where each turn's answer is findable at a glance and the work behind it is one click away.

| Kind          | Name                                                      | Notes                                                             |
| ------------- | --------------------------------------------------------- | ----------------------------------------------------------------- |
| state         | settled                                                   | default                                                           |
| state         | running                                                   |                                                                   |
| skipped state | empty                                                     | an empty chat has no turns; the existing empty state is unchanged |
| skipped state | error                                                     | turn failures are covered on the edge-case screen                 |
| element       | Your message (`user-message`)                             | UserMessage (chat/turn/Turn.tsx)                                  |
| element       | Folded-rail stub row (`fold-stub`)                        | gap                                                               |
| element       | Work rail (narration, reasoning, tool runs) (`work-rail`) | gap                                                               |
| element       | File change card (never folds) (`file-card`)              | FileChange (chat/cards/FileChange.tsx)                            |
| element       | Answer prose (`answer`)                                   | Prose (chat/turn/Prose.tsx)                                       |
| element       | Turn footer (duration, Copy) (`turn-footer`)              | gap                                                               |
| element       | Latest turn's open rail (`latest-rail`)                   | gap                                                               |
| element       | Latest turn's answer (`latest-answer`)                    | Prose (chat/turn/Prose.tsx)                                       |
| element       | Latest turn's footer (`latest-footer`)                    | gap                                                               |
| element       | Running turn, frame by frame (`live-turn`)                | Activity (chat/turn/Activity.tsx)                                 |

## Edge-case turns (`edge-cases`)

Show how turns without a clean answer end: no closing prose, stopped, failed, or waiting on you.

| Kind          | Name                                        | Notes                                             |
| ------------- | ------------------------------------------- | ------------------------------------------------- |
| state         | no-reply                                    | default                                           |
| state         | stopped                                     |                                                   |
| state         | failed                                      |                                                   |
| state         | waiting                                     |                                                   |
| skipped state | empty                                       | each state is itself a single turn                |
| skipped state | loading                                     | the running state lives on the desktop transcript |
| element       | Rail that never folds (`open-rail`)         | gap                                               |
| element       | 'no reply' footer (`no-reply-footer`)       | gap                                               |
| element       | Stopped footer (`stopped-footer`)           | gap                                               |
| element       | Failure report (`error-card`)               | ErrorRow (chat/turn/ErrorRow.tsx)                 |
| element       | Failed footer (`failed-footer`)             | gap                                               |
| element       | Prose framing the ask (`ask-framing`)       | Prose (chat/turn/Prose.tsx)                       |
| element       | Ask card (`ask-card`)                       | AskRow (chat/turn/AskRow.tsx)                     |
| element       | 'Waiting for you' footer (`waiting-footer`) | gap                                               |

## Mobile transcript (`mobile-transcript`)

The same rules at phone width.

| Kind          | Name                                                 | Notes                                             |
| ------------- | ---------------------------------------------------- | ------------------------------------------------- |
| state         | settled                                              | default                                           |
| state         | running                                              |                                                   |
| skipped state | empty                                                | unchanged from today                              |
| skipped state | error                                                | same rules as the desktop edge-case screen        |
| element       | Folded-rail stub (`m-fold-stub`)                     | gap                                               |
| element       | Answer prose (`m-answer`)                            | MobileNativeChatPacedProse (mobile/src/session)   |
| element       | Turn footer (`m-footer`)                             | MobileNativeChatTurnStatus (mobile/src/session)   |
| element       | Reasoning tail (`m-think`)                           | MobileNativeChatReasoningRow (mobile/src/session) |
| element       | Streaming prose shown as the answer (`m-live-prose`) | MobileNativeChatPacedProse (mobile/src/session)   |
| element       | Live 'Working' footer (`m-live-footer`)              | MobileNativeChatTurnStatus (mobile/src/session)   |

## Gaps

- Desktop transcript / Folded-rail stub row (`fold-stub`)
- Desktop transcript / Work rail (narration, reasoning, tool runs) (`work-rail`)
- Desktop transcript / Turn footer (duration, Copy) (`turn-footer`)
- Desktop transcript / Latest turn's open rail (`latest-rail`)
- Desktop transcript / Latest turn's footer (`latest-footer`)
- Edge-case turns / Rail that never folds (`open-rail`)
- Edge-case turns / 'no reply' footer (`no-reply-footer`)
- Edge-case turns / Stopped footer (`stopped-footer`)
- Edge-case turns / Failed footer (`failed-footer`)
- Edge-case turns / 'Waiting for you' footer (`waiting-footer`)
- Mobile transcript / Folded-rail stub (`m-fold-stub`)
