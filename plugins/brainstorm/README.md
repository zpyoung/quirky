# Brainstorm

Breaking upgrade for API 2. Finish or export any important native work before updating. Native sessions cannot resume. The plugin leaves old files alone and starts with empty preferences. After approval in Settings → Plugins, use New brainstorm or type `/brainstorm <idea>`. Set standing instructions in Chat settings.

## Version 1.1

New batches put choices first and free text last. Options appear in two columns on desktop and phone. Use **Send answers** to submit the batch. A card already open during an update keeps its order, draft, and **Continue** action. The provider receives the revised instructions on the next turn after that answer.

## Building

Use Node 24 and the CLI from the same Quirky release. Extract the published SDK package into sdk/ with its package.json at the top level. Use `npm ci --ignore-scripts`, `npm test` and `quirky plugin pack --json`. The directory printed in the result is the release root. Only the official distribution or a trusted Git source from the publisher may install this identity.

For a private development build use your own publisher and an unreserved ID in quirky-plugin.json, disable the bundled plugin to avoid a duplicate slash command, then run `quirky plugin link .`. Review source and permissions. Run `quirky plugin dev` while editing. A pending question retains its fields, draft, and instructions until answered. A new revision must still accept that pending schema. A failed build leaves the approved version available.

## Editing the chat UI

Use a Quirky build and SDK with `onWorkflowPanel` support. The linked plugin owns the cards and progress panel in `src/ui/workflow.html`, `workflow.ts` and `workflow.css`. For example, edit `.workflow-action[data-style='warning']` in the stylesheet to restyle Pause. Save while `quirky plugin dev` is running to see the change in the open chat. You don't need to rebuild Quirky.

Quirky still draws agent previews, pin placement, sign-off and launch confirmations. Older clients and hosts use the native view in `src/view.ts`. Keep that view usable when changing the workflow.

## Behavior coverage

The plugin suite in `test.mjs` runs with the packaged SDK. Each event starts with a JSON round-trip of the previous state. The paired suite in `tests/e2e/plugin-workflow.spec.ts` drives the matching CLI through a Claude Code fixture. The fixture supplies scripted provider output. It does not use a paid account or a physical phone.

| Scenario                        | Fresh-session evidence                                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SC-1 · Composer                 | The paired suite starts the workflow in an ordinary chat from the manifest slash command. Native folder naming and old session discovery are retired.                              |
| SC-2 · New chat                 | `use-workflow-launch-start.test.ts` covers drafts, running and starting chats, failed launch, and retry. The provider cases use Claude Code, Codex and opencode inputs.            |
| SC-3 · Answer                   | The paired suite races two owners. The pending-step test in the plugin verifies the collapsed answer.                                                                              |
| SC-4 · Waiting                  | The pending-step test sends repeated completions without an answer. No timeout is stored.                                                                                          |
| SC-5 · Ordinary conversation    | Only owner actions settle a step. Ordinary successful turns in the pending-step test leave it open.                                                                                |
| SC-6 · Threads                  | Provider cases post and resolve comments. The review-points test checks version, screen, state, component and coordinates after resume.                                            |
| SC-7 · Rail changes             | Provider cases forbid silent edits and check dependent decisions after confirmation.                                                                                               |
| SC-8 · Chat changes             | The chat-edit test cancels an interruption and restores the previous open batch.                                                                                                   |
| SC-9 · Mock review              | Both destination cases revise HTML. The paired suite reads the preview through the artifact API. The pending-step case covers a project without a component library.               |
| SC-10 · Sign-off                | The review cases revise the spec and reject premature hand-off. The paired suite tries signing without confirmation first.                                                         |
| SC-11 · Destination and process | Review cases cover a plain folder and Git worktree, skill filtering and both destinations. The paired suite starts implementation here.                                            |
| SC-12 · Pause                   | The pending-step case fails a provider turn and resumes. To change providers, use the existing chat agent selector while paused, then Resume.                                      |
| SC-13 · Reopen                  | `chat-engine.test.ts` reopens the record, keeps a displaced draft and checks instruction delivery after changing providers. The frozen installation test restarts the paired host. |
| SC-14 · Invalid or missing step | The offline case exercises invalid and oversized steps and the one-reminder limit. `brainstorm-steps.test.ts` covers the step grammar.                                             |
| SC-15 · Read-only               | `workflow-read-only-policy.test.ts` and `workflow-tool-mapping.test.ts` exercise provider restrictions. Codex reports changes.                                                     |
| SC-16 · No research             | Each provider case checks the offline indicator after the agent reports missing research.                                                                                          |
| SC-17 · Phone                   | `fixture.json` drives paired answers, including decision changes, sealed previews, spec approval and implementation. The next session takes the alternative Done path.             |
| SC-18 · Instructions            | The start fixture checks standing guidance. The paired suite counts actual instruction copies at the provider and repeats the check across replacement.                            |

The agent can ask `code-path` where a path of the code goes, or what depends on a file. Quirky answers from the Code Intelligence plugin when the owner turned it on for the project. Without it the answer says why, and the agent reads the source as before.

The plugin has no background worker loop. A bound agent discovers its scoped tools with `quirky plugin chat list`. It can post a step from the session scratch directory. Only a human owner can authorize the approved artifact and launch work.
