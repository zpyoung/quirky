# Mercury M11: bot assignments

An assignment is one unit of delegated work on a bot item, kept in `fork-bots/bots.db` (schema 9).
It has one stable ID, so a replayed proposal, a restart or a second delivery of the same result
lands on the same record. This page is for whoever builds on assignments next and for anyone
checking why one won't finish.

## What an assignment carries

| Field                                           | Rule                                                                                                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ID                                              | Stable. `bot_assign` proposals choose `asg_<uuid>`; a child is `basg_<hash of parent and key>`. Opening an ID again with the same terms returns it; different terms throw `MercuryAssignmentConflict`.                    |
| Parent, root, depth                             | At most 3 deep and 6 children each, matching Mercury's own delegation limits.                                                                                                                                             |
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

A new head commit, seen by Quirky's PR refresh or reported by Shepherd, stales every piece of
evidence judged at another commit and wakes whoever judged it. A root's completion is a ready
result for you. Nothing here merges, releases or deploys; that stays with your rules and
`bot_pr_merge`.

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

A retry gives the assignment a new attempt. The old attempt's workers are stopped and its late
results refused, so a disconnected worker that comes back can't finish too. Cancelling cancels the
whole subtree in one write, withdraws its waiting deliveries and refuses new children. A worker
that reports its launch after the cancellation is stopped, not adopted.

## Mixed versions

Older hosts don't have `bots.assignments`, `bots.assign` or `bots.assignmentAction`; the desktop,
workstream panel and phone hide the section when the read fails. A build at schema 8 opens a
schema 9 store read-only.
