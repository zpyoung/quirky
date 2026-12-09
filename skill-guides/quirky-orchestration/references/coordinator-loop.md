# Coordinator loop

Load this reference for expanded DAG waves, per-invocation launch preferences,
same-terminal reuse, or review ownership. The compact guide remains the source
of truth for the loop order and completion boundary.

## Ready waves

Create independent Tasks before ending your turn. Encode only real dependencies,
then use the ready view as external memory:

```text
QUIRKY orchestration task-create --spec "<dependent work>" --deps <json_array> --json
QUIRKY orchestration task-list --ready --json
```

The default view caps specs at 160 characters; use `--full` for the original.
A nested worker must respect `nested_worker_depth_exceeded`; creating another
Run does not reset depth. Helpers show up with `creatorDispatchId` and report
to their creator. The Run's copy of a helper escalation is informational.

## Launch preferences

For a fresh Claude, Codex, Cursor, Antigravity, or Muse terminal, `--model`
accepts an opaque provider model ID. Pass it only when the user named a model;
otherwise omit it so the worker inherits the user's configured agent default.
Add `--effort` only when that model supports it:

```text
QUIRKY orchestration worker-start --task <task_id> --worktree current --agent claude --model opus --effort high --json
QUIRKY orchestration worker-start --task <task_id> --worktree current --agent muse --model muse-spark-1.3 --json
```

OpenCode also accepts `--model` in an existing worktree when the execution host
verifies its CLI version and model availability. Creating a new worktree with an
OpenCode model override is unsupported; use `--worktree current` or an existing
worktree selector, or omit `--model`. OpenCode effort is unsupported. Omit the
model to inherit its configuration; unsupported or unknown hosts refuse the
override explicitly.

`--effort` requires `--model`; neither option combines with `--terminal`. A
connected worker server must advertise launch-preference support before Quirky
forwards either field. Compare `launch.requested` with `launch.effective`; never
claim a model or effort from requested arguments alone.

## Reuse after settlement

The owning coordinator or worker can send fresh follow-up work to the settled
`dispatch:<id>` with `send --type dispatch`. For a planned Task, reuse an exact
live worker terminal if Quirky still proves that identity:

```text
QUIRKY orchestration worker-show --dispatch <dispatch_id> --json
QUIRKY orchestration worker-start --task <next_task_id> --terminal <agent_terminal_handle> --json
```

Use `worker-keep-open` when the user wants it kept. You don't need to retain a
worker to inspect output; `worker-read` can read its archive.

## Review ownership

A review-only `worker_done` authorizes synthesis of findings, not coordinator
file edits. Dispatch or hand off fixes unless the user explicitly assigned them
to the coordinator. If the user's plan names a next owner, post-review fixes and
PR preparation remain with that owner; the coordinator routes and synthesizes.
