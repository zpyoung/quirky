# Mercury M09: durable Bot deliveries

Quirky is the only scheduler for Bots. Every wake becomes one row in `fork-bots/bots.db` (schema 8,
table `bot_deliveries`) in the same write that settles its source, and a row leaves that table only
through guarded state changes. A send that might have reached the agent is never sent again on its
own: a receipt settles it, or you do. This page is for whoever builds on the delivery state next
(#1005 assignments, #1006 metering) and for anyone checking what a Bot does while Quirky is closed.

## What happens while Quirky is closed, asleep or offline

Nothing runs. Quirky never registers work with Mercury's own scheduler: the native connection
refuses every `cron.*` method locally, and Bot sessions are bound to the tool-free policy grant. On
the first scheduler pass after launch or wake (every 60 seconds), Quirky takes in what fell due:

| Trigger               | Occurrence key                                | Missed occurrences                                                                                                                       |
| --------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule              | `schedule:<bot>:<confirmedAt>:<due>`          | Coalesce into one wake. While a schedule wake is still waiting, later runs only move the schedule on. The next run is computed from now. |
| Wait or reminder      | `wait:<waitId>`                               | Fires once, however late.                                                                                                                |
| Check-back            | `check-back:<itemId>:<waitingSince>`          | Fires once per waiting period.                                                                                                           |
| Slack or Gmail        | `channel:<bindingId>:<eventId>`               | Each provider event once; the provider dedupe receipt commits with the row.                                                              |
| Paused or deferred    | `deferred:<time-ordered id>`                  | Kept in arrival order until the bot runs again. A replay of the same trigger while one waits is a duplicate.                             |
| PR transition         | `pr:<itemId>:<digest of the transition>`      | Each transition once; a replay finds the first wake.                                                                                     |
| Hosted review         | `review:<itemId>:<digest of the observation>` | Each observation once. Never kept for a paused bot.                                                                                      |
| Worker ask            | `worker-ask:<holdKey>:<revision>:<epoch>`     | Each prompt revision once.                                                                                                               |
| Your answer to a bot  | `answer:<askId>`                              | Once per ask.                                                                                                                            |
| A resumed capped item | `resume:<time-ordered id>`                    | Each resume once. The cap clears in the same write, and stays when the bot has no room for the wake.                                     |
| Avatar message        | `avatar:<time-ordered id>`                    | Each message once.                                                                                                                       |
| Before this schema    | `legacy:<ordinal>`                            | Migrated once from the old `queue:<botId>` arrays.                                                                                       |

A paused bot keeps its due waits and schedule cursor, and its waiting rows stay where they are.
Pausing stops new sends and discards nothing, receipts included. Bot settings, on the desktop and the
phone, show the next eligible wake (`bots.get` → `nextWakeAt`): the soonest of a waiting delivery's
retry time, the schedule's next run and a pending wait.

Event-driven wakes are taken in before anything is sent and then tried at once
(`deliverBotOccurrence`, or `resumeCappedItem` for a capped item you resume). The turns you send
yourself from Home still go out directly. When the bot can't run they wait as `deferred` rows.

## How a delivery moves

The drain sends at most five deliveries per pass. Each round takes one per bot, starting after the
bot served last (cursor `delivery-cursor`), and only the head of each chat's lane, so one chat's
turns keep their order. Each attempt has a 90-second bound. A bot whose launch hangs holds only
itself, and idle-chat expiry, tidy-ups and purges each run under their own error handling and bound.

| State            | Meaning                                                                   | Next                                                                   |
| ---------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `ready`, `retry` | Waiting; `retry` after a failure, with backoff of 30 s doubling to 15 min | Claimed by a later pass                                                |
| `leased`         | Claimed, nothing sent                                                     | `dispatching`, or back to `retry`                                      |
| `dispatching`    | The session and operation id were saved; the send may have left           | `accepted`, `unknown`, or `retry` if a receipt proves it never arrived |
| `accepted`       | A receipt proved the agent took it                                        | Final                                                                  |
| `unknown`        | Nothing proves either way                                                 | Asked again each pass; you decide                                      |
| `dead`           | Five attempts failed before reaching the agent                            | You decide                                                             |
| `cancelled`      | No longer applies, or you discarded it                                    | Final                                                                  |

An admission refusal, such as Mercury's `unattended-unmetered`, keeps the row waiting for 15 minutes
without spending an attempt or a wake, and is logged once per reason. So does a refusal from the
profile's one-turn gate (`mercury-turn-busy`), which gives back the attempt it had started. Unattended
work on a Mercury bot also waits whenever no budget port is wired (`unmetered`): metering fails
closed. The wake allowance (`bot_usage.wakes` and the item's rewakes) is charged once, in the same
write as the receipt. Taking in an occurrence key again with a different trigger is refused
(`conflict`).

## Interruptions and what settles them

A lease is taken over only once it has expired (two minutes), never because another process holds
it, so a second live drain can't take work the first may still be sending. One recovery runs at a
time, each receipt lookup is bounded (15 seconds), and a bot whose lookup stalls is passed over for
the rest of that pass.

| Last durable state           | On restart                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source settled, row `ready`  | Sent by the next pass.                                                                                                                                                                                                                                                                                                                                                                              |
| `leased`, lease expired      | Back to `retry`: nothing left.                                                                                                                                                                                                                                                                                                                                                                      |
| `dispatching`, lease expired | Asked by its receiver, saved before it left. Mercury: its own record under the stable submission id, whatever the host still holds. An authenticated admission with its generation adopts the receipt. A refusal before admission, or a send that never left, means retry. Claude: the host journal's own answer. A missing chat, journal row or Mercury record proves nothing and stays `unknown`. |
| `accepted`                   | Nothing.                                                                                                                                                                                                                                                                                                                                                                                            |

A launch that fails before the host records the chat, checked in the same process right after the
call failed, is retried with backoff.

Every attempt of one delivery is one Mercury submission. The host ledger accepts only
`<13-digit ms>-<32 hex>` operation ids minted within a day, and replays a refused one, so an
attempt's host id is the attempt's time plus a 32-hex identity derived from the delivery. Mercury's
submission id is `quirky-submit-<that identity>`, the same for every attempt. A new attempt goes out
only after proof the last one took no effect. Mercury sends a named submission again only after the
owner refused it before admission or when it provably never left. It refuses the id with a
different message, or while another chat of the profile holds it.

Owner controls, on `bots.delivery`: **Retry** a dead delivery keeps its submission id. **Send again**
on an unknown one is your choice of a new effect and gets a fresh id. **It ran** settles an unknown
one as delivered and charges it once. **Discard** stops one that waits or stopped.

## Handoff for #1005 and #1006

- Take in work with `runtime.deliveries.intake({ botId, occurrenceKey, source, trigger }, commitSource)`.
  `commitSource` makes the producer's own change in the same write and returns false, having written
  nothing, when that source moved on.
- Meter with `BotRuntimeDeps.deliveryBudget`. `reserve(row)` may refuse, with an optional
  `retryAt`, and costs no attempt. `commit(admission)` runs inside the receipt's write with the
  frozen `BotAdmissionContext` (delivery, bot, submission, session, host message id, receipt) and
  charges nothing: provider cost is metered per request. `release(row)` runs only when the delivery
  provably sent nothing, and is keyed by `row.id`. An uncertain outcome keeps its hold.
- The bots store is at schema 9: #1005 added the assignment tables ([bot-assignments.md](bot-assignments.md)). The next migration is 10.
- Admission stays `mercuryAdmitsTrigger`. Unattended work on a Mercury bot is refused in production
  until metered admission replaces that refusal; the tests use a test-only subclass, not a flag.
- Read receipts from `deliveries.get(id).receipt`: `host` (journal id), `mercury` (admission id,
  execution generation, authority epoch) or `owner`.

## Mixed versions and rollback

An older build that opens schema 8 gets a read-only bots store, so it can't run a second drain or
rewrite the rows. A newer phone talking to an older desktop sees no `deliveries` field and hides the
section; `bots.delivery` doesn't exist there. Disabling Mercury, or switching a bot back to Claude,
leaves its rows readable and sends them on the next pass if admission allows.

## Verifying changes

Unit and fake-host cases are in `src/main/bots/bot-delivery-drain.test.ts` (fairness with a fake
clock, accounting, the crash matrix, sleep and pause, Mercury admission) and
`bot-delivery-store.test.ts` (migration rehearsed twice, claim races). The
[Mercury real owner workflow](../../.github/workflows/mercury-real-owner.yml) runs the real session
cases in `src/main/mercury/mercury-session-real-gateway.test.ts`. The settings section is covered by
`tests/e2e/bot-deliveries-settings.spec.ts`.
