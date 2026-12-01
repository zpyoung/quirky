# Screens (mock v2)

## Starting a brainstorm (`start`)

Start a brainstorm from the new-chat menu or by typing /brainstorm in any native chat.

| Kind          | Name                                        | Notes                                                               |
| ------------- | ------------------------------------------- | ------------------------------------------------------------------- |
| state         | default                                     | default                                                             |
| state         | slash                                       |                                                                     |
| skipped state | empty                                       | the menu always lists the installed agents                          |
| skipped state | loading                                     | menus open from local state                                         |
| skipped state | error                                       | starting failures show in the brainstorm chat itself (paused state) |
| element       | New chat menu (`new-menu`)                  | DropdownMenu                                                        |
| element       | New brainstorm item (`new-brainstorm-item`) | DropdownMenu                                                        |
| element       | Agent picker (`agent-pick`)                 | Select                                                              |
| element       | Slash command menu (`slash-menu`)           | SuggestionList                                                      |
| element       | /brainstorm entry (`slash-brainstorm`)      | SuggestionList                                                      |

## Brainstorm chat (`chat`)

Answer each step as a card in the chat while the side panel shows the stage rail and decisions.

| Kind    | Name                                            | Notes               |
| ------- | ----------------------------------------------- | ------------------- |
| state   | default                                         | default             |
| state   | loading                                         |                     |
| state   | approaches                                      |                     |
| state   | design                                          |                     |
| state   | edit-confirm                                    |                     |
| state   | paused                                          |                     |
| state   | empty                                           |                     |
| element | Read-only until hand-off chip (`readonly-chip`) | ModeMarkerRow       |
| element | Answered step summary (`collapsed-step`)        | AskCollapsedSummary |
| element | Open step card (`step-card`)                    | AskCard             |
| element | Option preview (`option-preview`)               | AskPreviewFrame     |
| element | Other answer box (`other-box`)                  | Textarea            |
| element | Submit (`submit-btn`)                           | Button              |
| element | Comment thread on a block (`comment-thread`)    | gap                 |
| element | Approach card (`approach-card`)                 | Card                |
| element | Design section (`design-section`)               | Prose               |
| element | Looks right / Needs changes (`verdict`)         | ButtonGroup         |
| element | Live status line (`status-line`)                | Activity            |
| element | Composer (`composer`)                           | Composer            |
| element | Stage rail (`stage-rail`)                       | gap                 |
| element | Decisions list (`decisions-list`)               | gap                 |
| element | Change action on a decision (`decision-change`) | Button              |
| element | Change confirmation card (`edit-card`)          | Card                |
| element | Paused banner (`paused-banner`)                 | ErrorRow            |
| element | Resume (`resume-btn`)                           | Button              |
| element | Resume with another agent (`resume-other`)      | DropdownMenu        |
| element | Research skipped badge (`research-badge`)       | Badge               |

## UX review (`ux-review`)

Click through the agent's mock of the picked approach, pin comments on it, and give a verdict.

| Kind          | Name                                                      | Notes                                                                           |
| ------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| state         | chat-card                                                 | default                                                                         |
| state         | interact                                                  |                                                                                 |
| state         | comment                                                   |                                                                                 |
| state         | changes                                                   |                                                                                 |
| state         | phone                                                     |                                                                                 |
| skipped state | empty                                                     | the stage starts only once a mock version is registered                         |
| skipped state | loading                                                   | the mock is a local file; the chat's status line covers the build               |
| skipped state | error                                                     | a mock that fails to load shows the agent's error in the chat, same as a visual |
| element       | UX review card in chat (`ux-card`)                        | Card                                                                            |
| element       | Open review (`open-review`)                               | Button                                                                          |
| element       | Interact / Comment toggle (`mode-toggle`)                 | ToggleGroup                                                                     |
| element       | Desktop / Phone toggle (`viewport`)                       | ToggleGroup                                                                     |
| element       | Version picker (`version`)                                | Select                                                                          |
| element       | Show changes (`show-changes`)                             | Switch                                                                          |
| element       | Screen and state list (`screen-list`)                     | gap                                                                             |
| element       | Mock frame (`mock-frame`)                                 | HtmlFrame                                                                       |
| element       | Pin on the mock (`pin-marker`)                            | gap                                                                             |
| element       | Pin thread (`pin-thread`)                                 | gap                                                                             |
| element       | Pins list (`pins-list`)                                   | gap                                                                             |
| element       | Skip review / Needs changes / Looks right (`verdict-bar`) | ButtonGroup                                                                     |
| element       | Mock on the phone (`m-mock`)                              | MobileNativeChatVisualFrame                                                     |
| element       | Phone verdict bar (`m-verdict`)                           | ButtonGroup                                                                     |

## Spec review (`spec`)

Read the written spec, comment on sections and sign it off.

| Kind          | Name                                      | Notes                                                      |
| ------------- | ----------------------------------------- | ---------------------------------------------------------- |
| state         | default                                   | default                                                    |
| state         | signed                                    |                                                            |
| skipped state | empty                                     | the review opens only after the spec file is written       |
| skipped state | loading                                   | the spec is a local file read once                         |
| skipped state | error                                     | a missing spec file shows as the agent's error in the chat |
| element       | Spec file path (`spec-path`)              | Badge                                                      |
| element       | Spec section (`spec-section`)             | Prose                                                      |
| element       | Section comment thread (`section-thread`) | gap                                                        |
| element       | Sign off (`sign-off`)                     | Button                                                     |
| element       | Request changes (`request-changes`)       | Button                                                     |

## Hand-off (`handoff`)

Pick where implementation happens once the spec is signed off.

| Kind          | Name                                       | Notes                                                                |
| ------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| state         | default                                    | default                                                              |
| state         | started                                    |                                                                      |
| skipped state | empty                                      | both choices always exist                                            |
| skipped state | loading                                    | covered by the started state's progress line                         |
| skipped state | error                                      | worktree creation errors reuse the existing new-worktree error toast |
| element       | New worktree choice (`choice-worktree`)    | AskOptionQuestion                                                    |
| element       | Continue here choice (`choice-here`)       | AskOptionQuestion                                                    |
| element       | Start implementation (`start-btn`)         | Button                                                               |
| element       | Link to the new worktree (`worktree-link`) | Button                                                               |

## Mobile brainstorm (`mobile`)

Answer the open step from Quirky Mobile and glance at decisions.

| Kind          | Name                                 | Notes                                      |
| ------------- | ------------------------------------ | ------------------------------------------ |
| state         | default                              | default                                    |
| state         | decisions                            |                                            |
| skipped state | empty                                | the screen opens on an existing brainstorm |
| skipped state | error                                | same paused banner as desktop              |
| element       | Step card (`m-step-card`)            | MobileQuirkyAskCard                        |
| element       | Sealed preview (`m-preview`)         | MobileNativeChatVisualFrame                |
| element       | Decisions button (`m-decisions-btn`) | gap                                        |
| element       | Decisions sheet (`m-decisions`)      | gap                                        |

## Brainstorm instructions (`settings`)

Add your own guidance on top of the built-in brainstorm process.

| Kind          | Name                               | Notes                                                     |
| ------------- | ---------------------------------- | --------------------------------------------------------- |
| state         | default                            | default                                                   |
| state         | empty                              |                                                           |
| skipped state | loading                            | settings load with the app                                |
| skipped state | error                              | saving reuses the settings page's existing error handling |
| element       | Your instructions (`instructions`) | Textarea                                                  |
| element       | Save (`save`)                      | Button                                                    |

## Gaps

- Brainstorm chat / Comment thread on a block (`comment-thread`)
- Brainstorm chat / Stage rail (`stage-rail`)
- Brainstorm chat / Decisions list (`decisions-list`)
- UX review / Screen and state list (`screen-list`)
- UX review / Pin on the mock (`pin-marker`)
- UX review / Pin thread (`pin-thread`)
- UX review / Pins list (`pins-list`)
- Spec review / Section comment thread (`section-thread`)
- Mobile brainstorm / Decisions button (`m-decisions-btn`)
- Mobile brainstorm / Decisions sheet (`m-decisions`)
