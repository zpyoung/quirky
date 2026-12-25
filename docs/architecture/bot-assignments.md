# Mercury M11: bot assignments

An assignment is one unit of delegated work on a bot item, kept in `fork-bots/bots.db` (schema 9).
It has one stable ID, so a replayed proposal, a restart or a second delivery of the same result
lands on the same record. This page is for whoever builds on assignments next and for anyone
checking why one won't finish.

## What an assignment carries

| Field                                           | Rule                                                                                                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ID                                              | Stable. `bot_assign` proposals choose `asg_<uuid>`; a child is `basg_<hash of parent and key>`. Opening an ID again with the same terms returns it; different terms throw `MercuryAssignmentConflict`.                    |
| Parent, root, depth                             | Durable assignments nest at most 3 deep with 6 children each. A `native` assignment is a leaf: it opens no children, and Mercury's ephemeral delegation inside it is one level only (see below).                          |
| Carrier                                         | `bot` wakes a standing bot on a new item. `worker` has the parent's bot launch Claude Code, Codex or another agent through the existing `agent.launch`. `native` is bounded research inside the parent's Mercury session. |
| Owner                                           | `owner`, `avatar` or `bot:<id>`.                                                                                                                                                                                          |
| Acceptance, permitted actions, deadline, budget | A child inherits what it leaves out and is refused anything broader: an action its parent lacks, a later deadline, another budget or a bigger `usd-micros:<n>` cap. `merge`, `release` and `deploy` can never be granted. |
| Result                                          | One accepted result per attempt. A second delivery of the same result ID is a duplicate; any other result is refused.                                                                                                     |
| Evidence                                        | Review, checks, monitoring and reproduction, each bound to the exact commit it judged.                                                                                                                                    |

The port in `src/main/mercury-tools/mercury-assignment-port.ts` is shared with #1002's
`bot_assign`; `BotAssignments` in `src/main/bots/bot-assignment-outcomes.ts` implements it.

## When an assignment may complete

Completion names the revision the caller read and succeeds only when nothing blocks it. The blockers
are the ones the desktop, workstream and phone show:

- no accepted result for the current attempt
- an implementation without a passing independent review and passing checks at its current head
- a review or monitor assignment without its own evidence at its subject's head
- an open child, or a done child whose evidence went stale
- a passed deadline

A new head commit, seen by Quirky's PR refresh or carried by the implementation's own result,
stales every piece of evidence judged at another commit and wakes whoever judged it. A judge never
moves the head: evidence naming any other commit, a monitor's included, is refused as
`stale-commit`. So is an implementation result naming a commit its attempt's head already moved past,
until the PR itself returns there or a retry clears that record. Every push to the PR the current
attempt last reported moves the head, even before a new result and however the PR's link is written,
and a return to an earlier commit wakes its judges again. An abbreviated or uppercase id is the same
commit in all of these checks, not a new one. At one commit, a judge's newer checks or monitor
verdict replaces its older one, so a rerun can turn a failure green; a review stands until the head
moves. A root's completion is a ready result for you. Nothing here merges, releases or deploys; that
stays with your rules and `bot_pr_merge`.

A reviewer is never the implementer: the same bot, or a worker session that also carried the
implementation, is refused as `self-review`.

## Reference workflow: a bug through triage to Shepherd

1. You or the Avatar assign the bug to a lead bot.
2. The lead delegates `triage` as native research, which reproduces it and reports.
3. The lead delegates `implement` to a worker and launches it from that item's chat.
4. The lead delegates `review` to another bot and `monitor` to Shepherd, both naming the fix.
5. The reviewer and Shepherd record evidence at the fix's head. A failed check or a new commit
   keeps the fix, and so the root, from completing.
6. Once all children are done at the same head, the lead reports and completes the root.

`src/main/bots/bot-assignments.test.ts` runs this on fixture bots with no model calls.

## Restarts, retries and cancellation

Every change and the wakes it owes are one write. Wakes go out as bot deliveries with source
`assignment` and keys `assignment:<id>:<event>`, so a resend after a restart is a duplicate. The
scheduler's `assignments` step sends owed wakes, cancels what ran past its deadline, stops retired
workers until that succeeds, and closes items a crash left open.

A retry gives the assignment a new attempt. The old attempt's workers are stopped, its opening wake
is withdrawn if it hasn't been sent, and its late results are refused, so a disconnected worker that
comes back can't finish too. Cancelling cancels the whole subtree in one write, withdraws its waiting
deliveries and refuses new children. A worker that reports its launch after the cancellation is
stopped, not adopted.

## Workers: host-held claims, exits and stops

The host that runs a worker decides what the worker is; the desktop only ever holds an opaque
token. `agent.launch` notes each launch on its own host, keyed by the caller that asked. Within 10
minutes, `agent.workerClaim` lets that same caller, and no other, claim the worker for one
assignment attempt. The host proves the process when it is claimed and pins it: a structured
chat's lease generation, or a terminal's PTY id and incarnation. It stores the claim beside its
profile data and returns a token. On this host the caller is the bot session itself. A paired
host sees only the desktop device, and one desktop can run several bots, so a device alone never
proves which bot owns a launch. For a bot's launch on a paired host the desktop mints a fresh
secret, keeps it on that bot's assignment link only, and sends its sha256 as `workerOrigin` with
`agent.launch`. The host records that hash with the launch (the first record of a launch stands,
so a replay never rebinds it) and echoes it on the result. The claim must present the secret as
`launchProof`, and a paired caller's claim on a launch without a recorded hash is refused.
`agent.workerState` and `agent.workerStop` act only on a token from the same caller and the same
assignment attempt:

| Refused                    | When                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `not-launched-by-caller`   | The caller didn't launch it, or the window passed: an unrelated session, a guessed id |
| `wrong-caller`             | Another bot session or paired device presents the token                               |
| `stale-attempt`, `retired` | An older attempt, or a claim whose worker was stopped, proven gone or taken over      |
| `claimed-elsewhere`        | Another assignment, or a newer attempt, already holds the worker                      |
| `launch-proof-mismatch`    | The launch was bound to another proof: another bot on the same desktop, or a guess    |
| `launch-unbound`           | A paired caller claims a launch no proof was bound to, such as a person's own launch  |

| Host proves                                                                                                                                                                                                                | Reads as                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| The claimed lease generation is live, or the claimed PTY incarnation is running and connected                                                                                                                              | live                                         |
| No session record; a newer lease on the same session id; a death recorded for the claimed lease; the PTY controller no longer runs it or runs another incarnation; the pane's shell back in front after its launched agent | exited, shown as `worker-disconnected`       |
| A release without proof; a disconnected PTY; an inventory it can't read; a host without these methods                                                                                                                      | unverifiable, shown as `worker-unverifiable` |

The stop checks again inside the operation. A session's close admits only the claimed lease
generation, and a terminal's exact single-PTY stop only the claimed incarnation, so every other
chat and pane keeps running. Anything unproven is refused. The link then shows
`worker-stop-needed` for you to stop it yourself. A local terminal's exit arrives at once through
`terminal.exited`; everything else is found by the claim and probe steps of each scheduler pass,
the first after a restart included. A host that can't be reached has refused nothing: the claim is
asked again each pass until the 10 minutes are up, and a worker being stopped gets five tries before
`worker-stop-needed`. A retry that lands in the same session takes the claim over,
and the old attempt's token stops working.

## Native research and Mercury's delegation

A bot's Mercury chat on a native research item gets one extra grant, Mercury's own
`delegate_task`, from an assignment grant contributor that runs at every bind. It applies only
while the bot owns the item, every assignment above it is open and permits research, the deadline
hasn't passed, and the assignment has a `usd-micros` cap. Nothing else is added, so delegated
children inherit the chat's restrictions. Those children are Mercury's own and ephemeral: Mercury
refuses grandchildren and more than 6 tasks a call, and none of them is a durable assignment, so
the 3-deep limit above counts only assignments Quirky keeps.

The grant is taken away the moment it stops applying, not at a reconnect. Canceling an assignment
(with everything below it), finishing it, or passing its deadline revokes the bound policy of
every open chat on a native item in that set and binds the grants as they are now, before any
further send from that chat leaves; a send made meanwhile waits for the new binding. These hold:

- The revoke is `session.policy.revoke` with the chat's `session_id` and the
  `revision` it bound. The owner checks only that revision against the binding it holds, so a late
  revoke never takes back a newer one, and the bind that follows is strictly higher. Quirky first
  ends the chat's tool-bridge bindings, so an MCP call already at the bridge fails instead of
  running on the old grant.
- A chat's binds and revokes run in order. A bind planned before a revocation is
  revoked as soon as it lands, before anything else on that chat runs.
- A refused revoke means the owner holds another binding or none, and the higher bind
  replaces it. A revoke with no answer closes that connection, which ends every binding on it, and
  the chat reads unavailable until it attaches again.

Only the affected chats are touched. A grant that narrows for a whole profile, such as a learning tool its owner turned off, goes through the same fence for every open chat of that one profile (`revokeMercuryProfileGrants`). A timer at the soonest open deadline runs the upkeep pass that
cancels it, instead of waiting for the next minute's tick.

Assignment wakes carry the assignment id and budget on the trigger for metered dispatch.

## What a Mercury bot does on its own assignments

A Mercury bot reports, records evidence, delegates and completes through four tools in its own MCP
catalog (`mercury-assignment-tools.ts`), so it no longer needs a Claude bot chat to deliver work.
Each tool runs the bot's own verb through the bots' gate, so every check above still applies.

| Tool                         | Verb                      | Acts for             | Needs granted                                                             |
| ---------------------------- | ------------------------- | -------------------- | ------------------------------------------------------------------------- |
| `quirky_assignment_result`   | `bot_assignment_result`   | `assignmentId`       | `commit` and `open-pr` for an implementation that names them              |
| `quirky_assignment_evidence` | `bot_assignment_evidence` | `fromAssignmentId`   | `reproduce`, `review` or `monitor` for that kind; checks take either      |
| `quirky_assignment_delegate` | `bot_assignment_delegate` | `parentAssignmentId` | `delegate`; a worker carrier is refused, since Mercury has no launch path |
| `quirky_assignment_complete` | `bot_assignment_complete` | `assignmentId`       | nothing more                                                              |

A call is refused unless all of these hold:

- The chat may propose. Review chats get no tools and channel chats only reads, so neither is
  offered these.
- The call isn't from a Mercury subagent (`delegated` origin).
- Quirky recorded the turn as yours, or as its wake for this bot (`bot:<id>`) naming exactly the
  assignment the call acts for, its current attempt and its budget. A timer, a tidy-up, another
  bot's wake, a wake from before a retry or an unmarked turn changes nothing, whatever attempt the
  call names.
- The bot carries that assignment, it is open, its deadline hasn't passed, and it was granted the
  action the call needs.

Cancel, retry and `bot_pr_merge` stay off this surface, and nothing here merges, releases or
deploys. A Mercury bot's unattended turns run only once spending is metered (#1006), so on a build
without metering only your own turns reach these tools.

## Mixed versions

Older hosts don't have `bots.assignments`, `bots.assign` or `bots.assignmentAction`; the desktop,
workstream panel and phone hide the section when the read fails. A paired host without
`agent.workerClaim`, `agent.workerState` and `agent.workerStop` proves nothing about its workers, so they read as
unverifiable and are never stopped on a guess. A host that predates launch proofs strips
`workerOrigin` without an echo. The desktop then keeps no proof for that launch and refuses its
claim itself (`launch-unbound`) without asking the host, so no claim ever rests on the device
alone. A desktop that predates launch proofs sends none, and a current host refuses its paired
claims the same way. A build at schema 8 opens a
schema 9 store read-only.
