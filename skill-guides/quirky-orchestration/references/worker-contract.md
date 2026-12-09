# Worker contract

The injected preamble is authoritative. Copy its command rather than
reconstructing flags. In particular, preserve the exact executable, worker
handle, Task ID, and Dispatch ID, and keep any other flag it carries (an older
Quirky host adds `--dispatch-capability`).

## Ask and resume

Use Quirky `ask` when a coordinator must answer. End your turn after recording
the question; Quirky wakes you with the answer. Don't open a local question TUI.

```text
QUIRKY orchestration ask --from <worker_handle> --question "<question>" --options "<choice-a>,<choice-b>"

QUIRKY orchestration ask --from <worker_handle> --resume <message_id> --timeout-ms 600000
```

`--wait`, `--timeout-ms` and `--resume` select the blocking form. Its default
wait is ten minutes, and `--timeout-ms` accepts a positive integer up to 1800000.

A timeout or disconnect leaves the original question pending. Resume its
message ID; do not create a duplicate question.

## Reading coordinator follow-ups

The coordinator steers a worker with `send --to dispatch:<id>`. Mail can wake
you or steer a running turn. Read it with:

```text
QUIRKY orchestration check --terminal <worker_handle> --json
```

Run it at each natural checkpoint — before starting a new file, after a test
run — and once more immediately before `worker_done`, so a redirect or a
cancellation lands before the Task settles. `check` names its caller with
`--terminal`, never `--from`. Stop checking after `worker_done`.

Plain `check` marks the returned batch handled; repeat to drain more mail.
Use `--peek` for non-consuming inspection. When a host requires acknowledgment,
the current CLI acknowledges the batch after writing it to stdout. If an
older client left an already-processed batch outstanding, run `check --ack
<delivery_id>` before checking again.

Do not use `run-use` to check your Dispatch's mail or bind the Run you work for.
You may resume a separate Run when your coordinator directs a handoff, but you
cannot use `--takeover-legacy`. Plain `check` returns your Dispatch's mail
unless you are coordinating a Run; report to your coordinator with `send`.

If a plain `check` (no `--run`) returns `consumer_fenced`, this process no longer owns its Dispatch:
the Attempt was re-attached to another worker or settled without you. Stop, do
not send `worker_done`, and do not retry the check. An empty `check` never means
you were replaced; `consumer_fenced` is the only way you learn that.
If `send` or `ask` returns `consumer_fenced`, the command ran from another
party's terminal (a coordinator or another worker); run it from your own terminal.

## Helper workers

When the preamble has a SUB-DISPATCH section, start helpers on your own
Dispatch's Run. Do not `run-create` or `run-use` for them.

```text
QUIRKY orchestration worker-start --from <worker_handle> --spec "<sub-task>" --worktree current --agent <agent> --json
QUIRKY orchestration reply --from <worker_handle> --id <message_id> --body "<answer>"
```

Their questions, escalations, and `worker_done` arrive in your own `check`, next
to your coordinator's mail. The Run gets an informational copy of each
escalation. Answer helper questions with `reply` and account for each helper
before sending your own `worker_done`. After you settle, a helper
still running reports to your coordinator's Run.

In a workstream, helpers count toward its worker cap and can never take the
last slot, which stays with the orchestrator. A `workstream_worker_cap` refusal
means do the sub-task yourself or wait for a worker to finish.

## Escalation

Escalate only before completion and only when the coordinator must intervene:

```text
QUIRKY orchestration send --from <worker_handle> --type escalation --subject "Blocked: <reason>" --body "<details>" --task-id <task_id> --dispatch-id <dispatch_id>
```

## Completion

Send exactly one terminal report. `--body` is three sentences: what changed,
what was found, and what remains. Use `--outcome failed` when the requested work
is not complete; never hide failure in prose or silently exit.

Append `--files-modified` or `--report-path` only when applicable, using actual
paths. Do not send documentation placeholders as metadata.

```text
QUIRKY orchestration send --from <worker_handle> --type worker_done --subject "<short status>" --body "<three sentences: work, findings, remaining>" --task-id <task_id> --dispatch-id <dispatch_id> --outcome succeeded
```

After `worker_done`, end the dispatched turn and idle. Do not poll, close your
own terminal, or begin unrelated work. A later direct user instruction is new
user-owned work and must not reuse settled lifecycle IDs; a supervised follow-up
arrives with a fresh preamble and Task block.
