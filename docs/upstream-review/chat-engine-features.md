# Chat engine features: Quirky's own and ported

Each upstream review reads this list to tell Quirky's chat features from upstream drift: anything upstream ships beyond what a row here already covers is a candidate port. Every chat port adds or updates its row in the same change. The rules for porting are in the chat engine spec (`docs/quirk/specs/2026-12-08-chat-engine-upstream/logic.md`).

The base under every row is Orca's v1.4.237 engine, which Quirky forked and now owns: the `agentSession` RPC family, the journal, capability gating and the Claude, Codex, ACP and pi adapters. A row marked "Orca base" came with the fork and hasn't been reworked since.

## Conversation control

| Feature                 | Origin                        | Source                                                                                                               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rewind to a message     | Orca base, extended by Quirky | Orca #30400, #30394, #31231; Quirky #754; stablyai/orca #34239                                                       | Quirky's harness switch adds segment-aware rewind: a target on an earlier harness returns the chat to it, and a harness without native rewind starts fresh from the transcript. #34239 lets a Claude chat rewind to its first message.                                                                                                                                                                                                                                                          |
| File rewind             | Ported, extended by Quirky    | stablyai/orca #57132, #57487, #57523, #57498, #57673, #57754, #57937, #58004, #58057, #58104, #58121, #58176, #57928 | Lifted `checkpoints/` module on Quirky's journal connection, behind `agent-session.rewind-files.v1`. Quirky's own additions: files restore before the provider rewind (a failed restore refuses with the chat untouched); a restore refuses with `head-moved` once HEAD is off the checkpoint's parent; each restore snapshots the workspace first and `agentSession.undoRewindFiles` puts it back (one per chat); a send in flight or a working terminal agent in the worktree counts as busy. |
| Fork                    | Quirky                        | zpyoung/quirky #792                                                                                                  | Header and per-turn Fork. Claude, Codex and ACP agents copy the whole conversation and mark the fork point; other harnesses get a fresh chat seeded from the journal up to the turn.                                                                                                                                                                                                                                                                                                            |
| Plan mode               | Quirky, with upstream deltas  | zpyoung/quirky #690, #698; stablyai/orca #34549                                                                      | Quirky's plan and mode rows and plan cards. #34549 returns Claude to its own approval mode once a plan is approved.                                                                                                                                                                                                                                                                                                                                                                             |
| Harness switch mid-chat | Quirky                        | zpyoung/quirky #754                                                                                                  | Usage-limit hand-off stays manual.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Queue and steering      | Orca base                     |                                                                                                                      | Wave 2 rebuilds it on journal schema 4 (Send all, per-message agent, reply to a message, `/btw`).                                                                                                                                                                                                                                                                                                                                                                                               |
| Reply to a message      | Ported                        | [stablyai/orca #42650](https://github.com/stablyai/orca/pull/42650)                                                  | Desktop adds a quote to the next message; the phone adds an editable quote from the message menu. Replies use ordinary message text, so older clients can still read the quote.                                                                                                                                                                                                                                                                                                                 |

### Stripped from the lifted checkpoint module

Quirky is macOS only, so later upstream diffs to `checkpoints/` touch code that is gone here. Removed:

- `wslDistro` on `CheckpointGitTarget`, every helper and the rows (the unreleased `wsl_distro` column too), plus `checkpointWslDistro`.
- `git-checkpoint-wsl-capture.ts`, WSL UNC path mapping (`toWindowsWslUncPath`, `parseWslUncPath`), the WSL path-safety checks (`isSafeWslHostPosixPath`, `assertSafeWslPosixPath`, `isRoundTripSafeWslPosixPath`) and WSL top-level and realpath probes in workspace scopes.
- `process.platform === 'win32'` branches: `core.longpaths` (`checkpointLongPathsArgs` and every `longPaths` argument), backslash separators, case-folded containment and `USERPROFILE`.
- The WSL-only test cases.

## Chat surfaces and collaboration

| Feature                              | Origin | Source                    | Notes                                       |
| ------------------------------------ | ------ | ------------------------- | ------------------------------------------- |
| v1 chat view                         | Quirky | zpyoung/quirky #739       | Replaces Orca's chat view and message rail. |
| Model and mode chips                 | Quirky | zpyoung/quirky #753       |                                             |
| Native chat as its own Chat provider | Quirky | zpyoung/quirky #756       |                                             |
| Brainstorm                           | Quirky | zpyoung/quirky #757       |                                             |
| Unified skills                       | Quirky | zpyoung/quirky #770       |                                             |
| Consult and debate                   | Quirky | zpyoung/quirky #797, #808 |                                             |
| `@@handle` pings                     | Quirky | zpyoung/quirky #804       |                                             |

## Restart survival

| Feature                 | Origin | Source                                                     | Notes                                                                                                                                                                       |
| ----------------------- | ------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider relay host     | Ported | [Orca #47229](https://github.com/stablyai/orca/pull/47229) | The terminal daemon can keep an agent and replay its output.                                                                                                                |
| Codex restart survival  | Ported | [Orca #47783](https://github.com/stablyai/orca/pull/47783) | A working desktop Codex chat reattaches to the same app-server and replays output. Hosts without relay support still use normal resume.                                     |
| Claude restart survival | Ported | [Orca #47819](https://github.com/stablyai/orca/pull/47819) | A working desktop Claude chat keeps its Claude Code process and outstanding permissions. When a daemon cannot keep it, Quirky resumes from the Claude transcript as before. |

## Upstream items looked at and not taken

These stay open for the owner at the next review.

- **Fork through the chosen response** (stablyai/orca #38326, #39168, #39823): upstream's copy stops at the response a fork starts from. Quirky's copies the whole conversation and marks the fork point, so changing it changes Quirky's fork.
- **Portable rewind on the live harness** (stablyai/orca #57081): upstream rewinds an agent with no native rewind by starting a fresh agent session with the kept history. Quirky does this only when the target sits on an earlier harness; a single-harness pi or omp chat still can't rewind.
- **`/fork` while a reply runs** (stablyai/orca #39257, #42215): Quirky refuses a fork while the chat is working.
- **Build and Plan interaction mode** (stablyai/orca #38286, #43738): overlaps Quirky's plan mode; OpenCode's Plan agent rides on it.
- **Fork polish** (stablyai/orca #39255, #39577, #42370, #40668): button spinner, typed text after `/fork`, "Fork" name prefix, actions on the latest reply. Quirky's view has its own fork entry points.
