# Messaging and gates

Load this reference for inbox replay, attempt-specific guidance, group
addresses, blocking questions, or coordinator-managed DAG decisions.

A successful `send` proves durable enqueue. Wake and nudge are best-effort
attention only: neither proves the recipient read the message, began a turn, or
accepted steering.

## Coordinator delivery loop

Omit `--terminal` in your own Quirky session. `check` never takes `--from`.
Run it on wake to read and mark handled the oldest FIFO batch (up to 50
messages). Use `--peek` for unread rows without consuming them, or `--all`
for history. Check again if more mail is waiting. When you're done preparing
or handling mail, end your turn; Quirky wakes you for reports.

`check --ack <delivery_id>` acknowledges just that batch. An older host may
require explicit acknowledgment; the current CLI sends it after writing the
batch to stdout. Use manual `--ack` when a batch you already processed was
left outstanding. Add `--wait`, `--unread`, `--peek`, or `--all` if you need to
combine acknowledgment with another read. Concurrent waits woken together
share one batch. `--types` filters what wakes a wait, not the FIFO batch it
returns.

## Addresses

Use a stable Dispatch address for attempt-specific coordinator guidance:

```text
QUIRKY orchestration send --to dispatch:<dispatch_id> --type dispatch --subject "Follow-up" --body "<guidance>" --json
```

Do not substitute a remote terminal handle. Omit `--from` for ordinary
coordinator calls; a dispatched worker instead copies the exact `--from` and
other arguments in its preamble. `check` is the exception: it identifies
its caller with `--terminal`, never `--from`.
Use `--interrupt` with an exact local Dispatch only when you need it to stop
its current turn before handling the mail. Check the receipt: a stop request is
not proof that the turn stopped. For a settled local worker, an actionable send
can start a successor Dispatch; use the new ID from the receipt.

Group addresses include `@all`, `@idle`, `@claude`, `@codex`, `@opencode`,
`@gemini`, `@droid`, `@grok`, `@cursor`, and `@worktree:<id>`. Every group but
`@worktree:<id>` means the live Dispatches of the sender's own Run. Mail goes
to each `dispatch:<id>` mailbox, except a worker coordinating a child Run
receives it in that `run:<id>` mailbox. A sender bound to no Run is refused;
`--run` must match the group audience and never grants membership.
A Run group excludes its owning coordinator; a worker raising a blocker sends
to `run:<id>`. A worker that created its own Run addresses that Run's workers,
not its siblings. `@worktree:<id>` reaches matching workspace terminals,
including coordinators. Use groups only for intentional fan-out status or
questions. `worker_done`, heartbeat, and other
Dispatch lifecycle messages never target groups.

## Questions and gates

A worker uses `ask`, then ends its turn. The coordinator answers with `reply`;
the worker receives the answer as mail. A helper's question goes to the worker
that started it. If a blocking ask times out, resume the same question ID.

Use a gate only for a coordinator-owned Task-DAG decision:

```text
QUIRKY orchestration gate-create --task <task_id> --question "<decision>" --options <json_array> --json
QUIRKY orchestration gate-resolve --id <gate_id> --resolution "<choice>" --json
QUIRKY orchestration gate-list --task <task_id> --json
```

Pass `json_array` using the quoting rules of the active shell; do not copy POSIX
single-quote syntax into a shell that does not share it.

Do not create a gate merely to answer a worker's `ask`.

## Worker permission prompts

If a worker reports a permission prompt, pass it to the user. A coordinator
can answer only when the user enabled coordinator approvals and explicitly
authorized that exact decision. Copy the Dispatch and prompt IDs from the
report and record the reason:

```text
QUIRKY orchestration approval-answer --dispatch <dispatch_id> --prompt <prompt_id> --decision <allow|deny> --reason "<reason>" --yes
```

The response confirms delivery of the decision. It does not confirm that the
worker ran the tool. When the preview is incomplete, Quirky refuses `allow`.
Ask the user to review the full request and answer in the worker’s terminal.
