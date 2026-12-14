# Brainstorm

Breaking upgrade for API 2. Finish or export any important native work before updating. Native sessions cannot resume. The plugin leaves old files alone and starts with empty preferences. After approval in Settings → Plugins, use New brainstorm or type `/brainstorm <idea>`. Set standing instructions in Chat settings.

## Building

Use Node 24 and the CLI from the same Quirky release. Extract the published SDK package into sdk/ with its package.json at the top level. Use `npm ci --ignore-scripts`, `npm test` and `quirky plugin pack --json`. The directory printed in the result is the release root. Only the official distribution or a trusted Git source from the publisher may install this identity.

For a private development build use your own publisher and an unreserved ID in quirky-plugin.json, disable the bundled plugin to avoid a duplicate slash command, then run `quirky plugin link .`. Review source and permissions. Run `quirky plugin dev` while editing. A pending question retains its fields, draft, and instructions until answered. A new revision must still accept that pending schema. A failed build leaves the approved version available.

## Behavior coverage

| Scenarios           | Coverage                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SC-1 and SC-2       | The workflow manifest supplies launch routes. Client launch tests exercise draft creation, failure, and admission. Native storage and folder naming are retired. |
| SC-3 through SC-8   | test.mjs covers pending state, threaded comments, decisions and confirmations across serialized transitions. Ordinary chat never sends an answer event.          |
| SC-9 through SC-11  | Both destination tests exercise mock revisions, section review, sign-off and available implementation processes.                                                 |
| SC-12 through SC-14 | Resume and invalid-step cases in test.mjs and brainstorm-steps.test.ts cover saved state, stalled turns and size limits.                                         |
| SC-15               | Generic Claude Code and opencode gate tests cover denied writes. Codex reports changes.                                                                          |
| SC-16 through SC-18 | The provider cases cover skipped research and guidance. Phone and desktop share the action descriptors and the host's concurrent-owner tests.                    |

The plugin has no background worker loop. A bound agent discovers its scoped tools with `quirky plugin chat list`. It can post a step from the session scratch directory. Only a human owner can authorize the approved artifact and launch work.
