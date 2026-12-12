# Screens: native chat message redesign

The screen inventory for the signed-off mock (`mock.html`, v3). Each element names the repo component it builds on. An element with no component is a gap, and each gap is an open question in [logic.md](../logic.md#open-questions).

## Desktop transcript

Read a chat: messages as bubbles, the agent's work folded into hooked runs, tasks and answered questions in the stream.

**States:** Finished · Compact (default), Finished · Detailed, Live, Find in chat.  
**Skipped:** empty (a new chat's empty state doesn't change), error (turn errors keep ErrorRow; a failed step is covered by Compact).

| Pin               | Element                                | Component                                   |
| ----------------- | -------------------------------------- | ------------------------------------------- |
| user-bubble       | User bubble, teal tint                 | `Turn.tsx` UserMessage                      |
| assistant-bubble  | Assistant prose bubble                 | `Prose` + `TurnBlockFrame`                  |
| work-run          | Hooked work run with steps             | `Activity`, rebuilt                         |
| thought-step      | Thought step and live tail             | `ReasoningRow`                              |
| tool-step         | Tool step with glyph, command, output  | `Activity` CallRow, rebuilt                 |
| task-card         | Subagent and task card                 | `AgentsCard` + `SubagentRow`                |
| answered-question | Answered question in a bubble          | `AskRow`                                    |
| notice            | Restart and harness-switch notices     | `ChatCompactionMarker`, `SwitchRow`         |
| time-stamp        | Time stamp on gaps                     | gap                                         |
| unread            | Wavy unread line                       | gap                                         |
| chips             | Issue, PR, commit and file chips       | gap                                         |
| quote             | Quoted reply preview                   | `ChatReply` + the reply quote in `Turn.tsx` |
| visual            | Wide content with full-size button     | `VisualBlock` + `ui/dialog`                 |
| task-strip        | Running-tasks strip above the composer | `BackgroundTasksStrip`                      |
| attention-band    | Open question or permission band       | `ChatQuestionBand`                          |
| find-bar          | Find in chat opening a folded step     | `use-chat-find-matches`                     |
| composer          | Composer                               | `Composer`                                  |

## Chat appearance

Choose how much of the agent's work shows by default.

**States:** default. **Skipped:** error (a local setting with no load step).

| Pin     | Element                         | Component               |
| ------- | ------------------------------- | ----------------------- |
| density | Work detail: Compact / Detailed | `AppearanceChatSection` |

## Phone transcript

The same transcript on the phone app.

**States:** default (shows a finished session and a live session side by side). **Skipped:** find (the phone has no find-in-chat).

| Pin              | Element                             | Component                                                   |
| ---------------- | ----------------------------------- | ----------------------------------------------------------- |
| phone-transcript | Finished session                    | `MobileNativeChatMessage` + `MobileNativeChatToolRun`       |
| phone-live       | Live run, strip and permission band | `MobileNativeChatLiveLine` + `MobileNativeChatReasoningRow` |
