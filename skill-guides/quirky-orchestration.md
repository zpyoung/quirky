---
name: quirky-orchestration
description: >-
  Coordinate supervised Quirky workers, or work as a dispatched worker
  (ask, mail, worker_done): supervised dispatch, threaded questions and replies,
  worker reports, task dependencies, decision gates,
  coordinator loops, and decomposing work across agents. Use `quirky-cli` for full
  ownership handoffs — "hand off", "handoff", "handover", "give this to another
  agent", "another worktree" — unless asked to supervise, monitor, or coordinate
  a DAG, and for terminal control, lightweight terminal prompts, shell commands,
  Quirky worktree management, and reading or waiting on terminals.
---

# Quirky orchestration

Orchestration is Quirky's structured coordination layer. It records who owns work,
which attempt is authoritative, and when supervised work has settled.

## Outcome

**Result:** every in-scope Task has one explicit outcome and every settled worker
terminal has a next owner or cleanup decision. **Next consumer:** the user who
requested supervision. **Done:** all expected Dispatches have settled, their mail
has been handled, and your report names each Task's outcome, evidence, and any
unresolved blocker.

**Safe failure:** preserve work and authority and report the state as unknown or
`unverifiable`. Only positive proof of exit authorizes stop, abandon, or retry,
and only an accepted settlement authorizes release. Every other observation,
absence included, is a checkpoint.

## Classify the role

| Current context                                                                                                                                | Role                    | Route                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| The user explicitly asks to supervise, monitor, wait for results, track completion, coordinate a DAG, use a decision gate, or manage ask/reply | Coordinator             | Use the supervised loop below                                                    |
| The current prompt contains a live injected preamble with Task and Dispatch IDs                                                                | Dispatched worker       | Follow the preamble and the worker obligations below                             |
| The user asks to hand off ownership or start another agent/worktree without supervision                                                        | Handoff owner           | Use `quirky-cli`; create no Run, Task, or Dispatch and do not monitor completion |
| A message carries a legacy authority label                                                                                                     | Compatibility operator  | Load the legacy contract reference before any lifecycle mutation                 |
| No live preamble and no explicit supervision                                                                                                   | Ordinary terminal agent | Do not emit lifecycle messages; use `quirky-cli` for terminal/worktree work      |

Model or effort selection does not make a handoff supervised: `quirky-cli`'s
`worktree create --agent` and `agent launch` take `--model` and `--effort`, and
open a terminal, or a chat with `--agent chat --engine <agent>`, as `worker-start` does.
Never substitute a non-Quirky subagent tool when Quirky orchestration provenance was
requested.

## Authority and safety floor

- A Run is a durable namespace and coordinator inbox; it does not schedule or
  place workers. A Task is work. A Dispatch is one authoritative Task attempt.
- Lifecycle authority comes from the active Dispatch, not a terminal title,
  copied ID, old database row, provider transcript, or visible pane.
- Workers use the exact executable, handle, Task ID, and Dispatch ID in the live
  preamble, plus any other flag it carries. Never reconstruct, translate, or
  broaden those arguments.
- After remote start, address the worker by Dispatch ID. The execution host owns
  process, filesystem, transcript, stop, and cleanup facts. Preserve the verdicts
  `live` / `unverifiable` / `exited`; contact loss is not process death.
- Liveness is layered: `worker-list`'s `projection.liveness` is the fleet verdict
  for the agent; `worker-show`'s `observation.status` is PTY liveness only. A live
  terminal can still hold a dead or stuck agent.
- Folder workspaces are valid; never require Git or assume a worktree.
- Clients and remote servers update independently. Treat unknown optional fields
  as absent. A new stream operation requires advertised capability because old
  decoders may silently drop unknown opcodes. Never fall back to local execution
  when remote authority or capability is unproven.
- Use the executable you used to run `skills get` for the entire run. In the
  examples below, replace `QUIRKY` with it; do not create a shell variable or run
  `QUIRKY` literally. If it fails, report that exact error instead of switching.
- `QUIRKY status --json` shows your Quirky session ID as `caller.quirkySessionId` when you have one.
- A successful `orchestration send` proves durable enqueue; its wake or nudge is
  best-effort attention only and does not prove the recipient read or accepted it.

## Worker obligations

The injected preamble is authoritative. A dispatched worker must:

1. Do the current Task. Use the preamble's `ask` command for a coordinator
   question, then end your turn. Quirky wakes you with the answer on current
   hosts. If a blocking wait times out, resume the same question ID.
2. Read coordinator mail on wake and at natural checkpoints, including just
   before `worker_done`: `QUIRKY orchestration check --json`. Process every
   returned message; run `check` again if more is waiting.
3. Send `worker_done` once, with both lifecycle IDs, explicit `--outcome
   succeeded` or `--outcome failed`, and a short summary of what changed and
   what remains. Add `--files-modified` or `--report-path` only for real values.
   End your turn after the report; do not poll or start new work.

A direct user instruction after completion starts new user-owned work and takes
precedence over the idle rule. Do not reuse the settled lifecycle IDs.

## Canonical supervised loop

Confirm the runtime, bind a Run, and start the independent wave before ending
your turn. `worker-start --spec` creates the Task and its first attempt together.
Use `--spec-file <path>` (or `--spec-file -` for stdin) for longer instructions.

```text
QUIRKY status --json
QUIRKY orchestration run-create --objective "<objective>" --json
QUIRKY orchestration worker-start --spec "<worker A task>" --worktree current --agent codex --json
QUIRKY orchestration worker-start --spec "<worker B task>" --worktree current --agent claude --json
```

End your turn after dispatching the wave. Quirky wakes you for questions,
escalations, completion, and workers that stop before reporting. Don't poll
with `check --wait` or a background command.

After a restart, resume your own Run with `run-use --id <run_id>`. A worker
cannot bind the Run it works for or an ancestor, and cannot use
`--takeover-legacy`; an already-bound no-op remains allowed. When its
coordinator directs a handoff, a replacement worker may resume a separate Run
with plain `run-use`.

If `worker-start` exits non-zero, do not relaunch. Read the receipt and load
`references/recovery-and-cleanup.md`. Diagnostics use `--full --json` on
`worker-show`; do not rerun a mutation just to get full output.

Use `task-create` plus `worker-start --task <task_id>` for planned fan-out with
dependencies or a retry of a known Task. Use dependencies only for real ordering
and prefer parallel waves over chains deeper than three or four steps; nested
workers obey the depth limit, and a new Run does not reset the caller's depth.
A dispatched worker starts its own helpers with `worker-start --spec` on the Run
it works for, without `run-create`; the helpers report to that worker.

On wake, use `QUIRKY orchestration check --json`. It marks the returned batch
handled; process each message and check again if more is waiting. `--peek` and
`--all` inspect without consuming. With an older host, the current CLI
acknowledges the batch after writing it to stdout. If an older client
leaves an already-processed batch outstanding, pass its ID to `check --ack`.

Reply to questions with `QUIRKY orchestration reply --id <message_id> --body
"<answer>"`. Match completion reports to the expected Dispatch. An empty
inbox is not a failure. If you need to inspect outstanding workers, use
`worker-list --json` and act on its `projection.nextAction` argv, if present.
Treat an unknown observation as unknown, not as permission to retry.

`worker-start` is the normal path, composing placement, terminal readiness,
prompt injection, and supervised resource ownership. `dispatch --inject` leaves
an operator-created process unsupervised and is only for an expressiveness gap.

## Task-spec contract

Every Task spec must be self-contained and name:

- **Target:** the files, component, or environment in scope.
- **Change:** the concrete result to produce.
- **Constraints:** invariants, compatibility rules, and do-not-touch boundaries.
- **Ownership:** what this worker may edit and any coordination boundary.
- **Observable acceptance:** the test, output, or evidence that proves completion.

## Completion accounting

An accepted `worker_done` settles the Task and Dispatch. Don't follow it with
`task-update --status completed`. Quirky normally archives and releases the
owned worker terminal after the turn ends. Keep it open with
`worker-keep-open --dispatch <dispatch_id>` when the user wants it kept, or
start it with `--keep-open`. For a terminal still owing explicit cleanup, use
`worker-release` only after settlement; never substitute `terminal close`.

## Conditional references

This compact guide is sufficient for the normal local loop. At an action gate
below, run `QUIRKY skills get quirky-orchestration --reference references/<file>.md` and
read only that document; `--references` lists the names. If the CLI rejects
`--reference`, run `QUIRKY skills get quirky-orchestration --full` once instead: it
returns this exact kernel and every reference, so read only the named one. If an
older CLI rejects `--full`, keep this kernel's safety floor, use that command's
`--help`, and never guess newer flags.

| Action gate                                                                                                   | Bundled reference                         |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Expanded DAG waves, launch model/effort, same-terminal reuse, or review ownership                             | `references/coordinator-loop.md`          |
| You are a dispatched worker and the live preamble does not answer your question, or `check` returned an error | `references/worker-contract.md`           |
| New worktree, exact workspace, SSH, or connected-server placement                                             | `references/placement-and-remote.md`      |
| Mail, follow-ups, group addresses, or decision gates                                                          | `references/messaging-and-gates.md`       |
| Failed/stopped/unknown attempts, retry, stop, abandon, keep-open, or uncertain release                        | `references/recovery-and-cleanup.md`      |
| Custom argv or terminal topology that `worker-start` cannot express                                           | `references/low-level-topology.md`        |
| Any legacy label, adopted Run, compatibility receipt, or takeover                                             | `references/legacy-contract-migration.md` |

Retired scheduler commands are not aliases for Run creation. Recovery commands
must provide their exact next action; follow it with the same selected executable.
