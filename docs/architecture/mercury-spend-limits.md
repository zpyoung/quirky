# Mercury M12: metered API calls and spending limits

Every Mercury call needs authorization, even when there’s no dollar limit. With a [native Avatar connection](mercury-managed-runtime.md#changing-avatars-mercury-provider), spending depends on how that connection bills:

- No per-token pricing: no dollar limits apply, even if another profile exhausted a shared limit. Provider quotas, pause and unattended opt-in still apply. Saved limits remain available when you switch back.
- Token billing: if rates are missing, manual calls can run without an estimate until a limit applies. Then you must supply rates before the next call. Unknown cost isn’t zero. Unattended work still requires an enforced limit.

For priced calls, Quirky reserves an upper estimate before sending the request and settles once afterward.

## What a limit guarantees, and what it doesn't

- **It caps Quirky’s estimate, not your provider’s bill.** Amounts use the list, catalog or manually supplied rates in effect when the turn started. Limits don’t cover development workers.
- **A call is refused before it's sent if its bound could cross a limit.** The bound counts every
  request byte as a token at the dearest input rate (the one-hour cache write), adds 4,096 tokens of
  framing and 10,000 per image, and adds every output token `max_tokens` allows. Haiku is priced at
  its long-prompt tier. Server tools, documents and fast mode have no byte bound, so the relay refuses
  them outright.
- **Hard limits need a metering owner.** An owner that advertises `quirky-spend-grant-v1` in hard
  mode names the admission behind every call (`__fixtures__/spend-grant-v1.json`). Quirky reads the
  mode from the runtime the owner's lease negotiated, never from the advertised name alone, and
  refuses an owner whose budget description contradicts it.
- **Nothing billable runs without a grant.** The relay refuses every call that carries none, and a
  turn on a profile with a paid route is refused before it is sent unless its owner meters in hard
  mode. That holds for turns you send as much as for unattended work, retries, delegated calls and
  compaction. An owner in mode off, or without the contract, runs a turn only while the profile has
  no paid route, where no call can be billed. Settings shows which mode a profile is in.
- **Pausing never waits on the record.** A pause marks the profile paused, ends its chats and
  routes and stops its owner, then writes the pause to the record. When the record or any step
  fails, the rest still run and the pause reports which step failed and whether the owner stopped.
  Resuming writes the record first, so a record that can't be read keeps the profile paused.

## How one call is metered

1. A turn you send, or unattended work Quirky sends, gets a grant from `MercuryProfileSpending.turn`.
   On a metering owner that's a random token minted for exactly that profile, launch, session and
   submission. Quirky keeps only its SHA-256 and sends the token in `prompt.submit` as `spend_grant`.
2. Each HTTP attempt carries the grant, session, admission, call id, a fresh attempt id, a call kind
   and, for delegated calls, the parent call. The relay refuses anything partial, repeated or
   mismatched.
3. `reserveMercuryAttempt` runs in one `BEGIN IMMEDIATE` transaction on `mercury/spend/spend.db`. It
   checks the grant, the pause, the price version, the bound, every day, week and month limit for
   the profile and the shared ones, and every cap up the grant's parent chain. Then it writes the
   attempt as `reserved`.
4. The attempt settles once: `settled` from the final cumulative usage, or `uncertain` with its whole
   bound kept when usage never arrived (cut stream, 5xx, revoked route). A 4xx or a request that
   never left settles at zero.

Attribution headers never go upstream. The relay supplies the credentials for the selected destination only.

## Restarts, sleep and two processes

Each process holds one row in `spend_holders` and beats every 30 seconds. Everything in it that spends
shares that holder (`mercury-spend-holder.ts`), so no part takes another for a vanished process after
the computer slept. When a holder hasn't beaten for two minutes, the next beat from any process
closes its grants and turns its reserved attempts uncertain. Uncertain amounts count until their
period rolls over and are never released early. A late settle from the same holder may still resolve
one with real usage. Grants live in memory, so after a restart the owner's grants are worthless.
Work resumed without a fresh grant is refused.

Two Quirky processes on one data folder share the record. SQLite's write lock serializes their
reservations, so only one can take a limit's last allowance.

## Owner controls

Limits are set per profile and shared, per day, week and month (local calendar, weeks from Monday).
A raise or removal asks you first and applies only if the limit still reads what you reviewed. The
per-turn cap covers a turn's calls, retries and delegated work together. Pausing a profile stops
new calls in every process at once, before its owner is stopped. Unattended work needs your opt-in
and an owner that authorizes each call. Only token-billed connections also need a limit. Limits change only on the computer; the phone
shows the estimate.

## Who a message is from

A Mercury chat runs a message only when Quirky's own main-process code recorded who sent it
(`mercury-dispatch-origins.ts`). Nothing a renderer, phone or model sends can write a mark. Marks
are kept in the spending record (`spend_dispatch_origins`, `mercury-dispatch-origin-store.ts`),
each bound to the chat, the message id, the profile and its store generation, and a SHA-256 of
the exact text Mercury runs. They hold no grant or token.

The adapter claims a mark once, in one IMMEDIATE transaction, when the host hands a message over.
A queued card goes out under a fresh id, so the adapter follows its journal link back to the id it
was queued with. A message is refused, and stays in the chat as a returned card, when:

- it has no mark, or its text differs from every marked version;
- its profile was reset since it was marked, or the mark names another profile;
- it was marked more than seven days ago;
- an earlier hand-over took its mark. That one may have run, so it's never sent again, even after
  a restart. The mark goes back only when nothing was sent: a refusal before the submit, or a submit
  Mercury rejected.

A mark made by another process, such as before a restart, gets no standing of its own. The turn
opens with a fresh grant, against today's pause, consent, opt-in and limits. An assignment's mark,
fresh or recovered, runs only while the assignment store confirms it at hand-over
(`bot-assignment-dispatch-authority.ts`): the mark's bot carries the assignment, names its current
attempt and spends from its budget, and the assignment and every ancestor are open and within
their deadlines. A replaced attempt, a closed or overdue assignment or parent, another bot's or
another budget's mark, a mark from before attempts were recorded, and a store that can't be read
all refuse the send before any spend opens.

- **Yours:** `agentSession.send` marks a send as yours only when it carries your transport's
  provenance, and so does editing a queued card (the edited text). Send-now, Send all and Resume
  add no mark: a card runs as whoever queued or last edited it. Two starts are yours too, each passed
  down explicitly from an RPC that checked your transport. One is the avatar start that turning
  the avatar on or switching its engine asks for. The other is opening a Mercury bot whose Home
  has no live chat, where the Home's seed is your turn. A restart, retry or delivery that happens
  around either of them is still Quirky's.
- **Quirky's:** every Bot delivery (an answered ask included, since the avatar may give the
  answer under a rule), a bot's tidy-up, the avatar's wakes and a Mercury avatar's restart seed
  are unattended. They're admitted only while the profile may spend without you, and the mark
  names its profile, so one profile's work can't open another's turn. An assignment wake carries
  its assignment id, budget reference and attempt, all kept in the record (schema v3). A reference that doesn't read as `usd-micros:<n>`
  refuses the send.

Unattended work stops if the profile loses permission, its owner can’t authorize calls, or a required spending limit is removed.

A message the avatar (or a bot through it) addresses to a Mercury chat isn't sent into it
directly. Main looks the session up in the bot store (`mercury-supervisor-chat-intake.ts`). Only
a bot's current ordinary chat on a Mercury engine takes it, as an `avatar` delivery through that
bot's durable intake, keyed by the sender's operation id. It is metered like any other bot work.
The avatar's own session, a tidy-up, a review or channel chat, a session a reset retired, and a
profile that can't spend without you all refuse it at once, with the reason. The avatar's
`liaison_message` takes the same route when a liaison's chat runs on Mercury. It's never your
turn.

## Not wired yet

- Paid internal routes such as memory capture and embeddings stay off. They have no grant, and a
  metering owner refuses them locally.

## Verifying changes

Fake-provider cases are in `mercury-spend-ledger.test.ts` (rollover, price change, two processes on
one file, limits you reviewed, unattended without a limit, your turn beside Quirky's work),
`mercury-supervisor-dispatch-spend.test.ts` (unmarked, replayed and misdirected messages, queued
hand-offs, cards recovered after a restart, changed text or profile, expired marks, assignments),
`mercury-supervisor-chat-intake.test.ts` and `avatar-liaison-message.test.ts` (messages into bot
chats, allowed and refused), `mercury-messages-relay-spend.test.ts`
(the race for a last allowance, a parent cap, a restart mid-stream, duplicate usage, missing usage,
unbounded requests, credit exhaustion, no secrets kept) and `mercury-spend-gate.test.ts`. Settings
is covered by `tests/e2e/mercury-spend-settings.spec.ts`.
