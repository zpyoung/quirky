# Observe: agent trace events on one host

Observe lets the host keep [trajectory events](../readme/plugin-sdk.md#agent-trajectories) from one
agent in one project. It is off until a person turns it on. Until then the host creates no file and
refuses every event.

Two agents send events: Pi-Bolt, from the chats on the host that runs them, and Pi Durable, read
back on the host from what its worker committed. Pi-Bolt's **Activity trace** module must be on;
Pi Durable needs nothing extra switched on in the chat. Observe must be on for the project.
Either setting alone collects nothing.

A Pi Durable chat's trace is historical only from committed entries: text still streaming and a
tool still running are shown in the chat but never exported. The host holds the worker's
acknowledgement until the committed entries are stored, so a crash replays them and Observe
keeps one copy. A turn whose start predates collection is marked as partly collected, and a
turn with no ending on record stays open in the trace instead of being closed by guesswork.

## Commands

```sh
quirky observe enable --project my-app            # one project and agent (pi-bolt unless --agent)
quirky observe status                             # grants, events, losses, exports, deletions
quirky observe history --project my-app           # the stored events
quirky observe cost --project my-app              # tokens, prices, lost cache reads, repeated reads
quirky observe stop --project my-app              # ends collection, keeps history
quirky observe erase --project my-app --yes       # deletes history, collection stays as it was
```

Add `--environment` for a paired server. The grant belongs to the host that holds the project's
files, and the CLI reaches the same methods there (`traceObservation.*`, capability
`trace-observation.v1`). Folder workspaces use `--project folder:<id>`. A project that is only on an
SSH host is refused, because its sessions can't prove who they are to this host.

There is no switch in the desktop settings and none on phones. A phone can call only
`traceObservation.cost`, for one chat. The host refuses it a whole project (`chat_only`).

A chat that is already open is collected from its next message on, or from that message's second model
request. `stop` ends collection at once: the host refuses whatever is still on its way.

## What a grant covers

| Part              | Meaning                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Host              | A profile or data folder copied to another machine keeps its history, but Observe is off there |
| Project and agent | One grant for each pair                                                                        |
| `--workspace`     | Only these workspaces. Without it, every workspace of the project                              |
| `--branch`        | Only sessions on these branches                                                                |
| `--hold-out`      | Never these workspaces, for example the ones an evaluation is scored on                        |
| `--export-to`     | Stores that may get a copy: `trajectdb`, or `plugin:<plugin key>`. None by default             |
| Limits            | 14 days and 32 MB by default, at most 90 days and 512 MB. The oldest events go first           |

Each time, the host takes the project, agent, workspace and branch from its own session record, not
from the request. A session must hold its own caller proof, and it can read only the open collection
of its own project. Reads by a paired client count as the person's.

## What is kept

`trace-event-sanitizer.ts` rebuilds each event from allowed fields before it reaches storage, an
export or a log. Event types, phases, outcomes, counts and times stay. So do names from the lists in
`trace-public-vocabulary.ts`. Every other string becomes a fingerprint, keyed to one collection:
equal inputs match inside it and nowhere else. The key is deleted when the collection closes, which
happens when you stop, erase or change the scope.

A model request can also say what stood in it, and a file read what it gave: fingerprints and sizes of
the tools, instructions, pins, compaction summary and conversation, in the order a provider reads them.
They have no text. The chat makes them with its own collection's key and the host keys them again, so
they can't be compared between projects or collections. They are in a table of their own, are deleted
with their event, and aren't exported. `traceObservation.read` returns them as `contexts`, by event ID.

An unlisted reason is kept as `other_<fingerprint>`, and a count too large to be real as unknown
(`redacted`). Raise `TRACE_POLICY_VERSION` for a policy change that needs new consent. Older grants
are then off and show as `needs-consent`.

## What is missing

`quirky observe status` counts what the history lacks:

- `refused`: events the host didn't keep, for example malformed ones.
- `past the limits`: events that the age or size limit removed.
- `never arrived`: holes in the sequence numbers of a source. They count from 1 to the newest one that
  came, so a lost tail doesn't show. Nothing up to an event that an older build stored counts, because
  that build didn't note what arrived.

A chat never waits for any of this. When it produces events faster than Observe takes them, the extension
drops some, and they show as `never arrived`.

## Cost and prompt reuse

`quirky observe cost` and `traceObservation.cost` calculate a report from the stored events each time.
They write nothing, call no provider and don't need TrajectDB. **Cost and prompt reuse** in a Pi-Bolt
chat's **Context** sheet shows it for that chat and its children, and so does the context drawer on a
phone. A host with an older Quirky has no answer, and each of them says so. `--json` has the requests
and turns too, the newest 100 of each. The sums cover all of them.

### What is counted

Each model request counts once, under its model, its turn, and the chat or child that made it. Only the
last revision of a streamed usage counts. A retry is another request. A replayed answer isn't billed,
so it isn't counted.

A request that is still running, or whose process was killed, has only a running total. Its tokens
count as the least it used, each sum names it among the requests that didn't report everything, and it
has no price. No loss is measured on it or from it.

A parent can say what a child spent in all. That adds only what the child's own requests lack:

- With none of them in the history, the total counts as one request (`child-total`).
- With some, what the total has beyond them counts as one more (`child-rest`). A charge beyond their
  charges pays for all of the child, so their estimates give way to it (`priced_with_child`).
- When the total says no more than they do, it is left out (`childTotalsLeftOut`).

A total is read as including the children below that child, so nothing counts twice. If there is neither
a total nor a request, the report says that the child is missing.

A number that nobody reported is unknown, never 0. Each sum says how many requests didn't report all of
it. The share read from the cache comes only from finished requests that reported both numbers. It is
unknown when their input is 0 (`no_input`), or when no input was reported along with its cache reads
(`usage_not_reported`).

| Price            | Where it comes from                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------- |
| Provider charge  | What the event reports as charged                                                         |
| Estimate         | `quirky-claude-list` or `quirky-openai-list`, the tables behind Quirky's usage statistics |
| Agent's estimate | What the agent calculated, under its name and version, when no table has the model        |
| None             | The request and its known tokens stay listed as unpriced                                  |

The version of a table is a hash of its prices, so it changes with any of them. A table applies only to
the provider whose list it is. An event doesn't say how long a cache write was to last, so a write gets
the five-minute price. Charges, estimates, tables and currencies are never added together.

### Lost cache reads

A provider can read back what the request before read from and wrote to its cache. When it reads less,
the difference is a loss, and that is measured. The explanation is the first of these that changed
since that request, in the order a provider reads a prompt:

1. The model
2. The tools, or only their order
3. The instructions, or only a date or time in them
4. The pinned context, with the project knowledge sent after it
5. The compaction summary
6. Earlier messages

**A change that coincides with a loss isn't proof of its cause.** When nothing recorded had changed, the
explanation is unknown. The provider may have dropped the cache, for example because it was too old.
It is also unknown when the chat's Pi-Bolt plugin or host didn't record the prompt, and after a restart
if only the conversation could have changed. An extension that Pi loads after Quirky's can change a
request once it was recorded.

The report has no cost for a single Pi-Bolt module. The definitions of its tools, for example the change
impact tools, count under the tools. Their answers count under the conversation.

`sameStartTokens` in the JSON estimates from the text how much of the start stayed the same, at 4
characters a token. Without a measured cache it compares with the request just before. It says what could have been reused, not what was.

### Avoidable tokens

Rule 1 looks at each successful call of Pi's own `read` that names the same file and lines as an earlier
one in the same conversation and branch. It takes the newest of the earlier ones and puts the later read
in the first group that fits:

| Group             | When                                                                    |
| ----------------- | ----------------------------------------------------------------------- |
| `revised`         | The content had changed                                                 |
| `afterCompaction` | A compaction had come between them                                      |
| `afterEviction`   | The earlier output had been shortened or left out                       |
| `leftOut`         | The later output was itself shortened or left out before it was sent    |
| `avoidable`       | None of these, so the model got the same text while it still had a copy |

The estimate is the size of the later output at 4 characters a token, once for each read. It doesn't
count again in the requests after it, and an output read back with the recall tool is in a group of its
own (`recalled`). It says how much was sent twice, not what it cost: most of it can be read from the
cache at a lower price, and the model may have needed another look. Raise `AVOIDABLE_TOKEN_RULE` when
the same events would give another number.

### Limits

- Pi makes two requests for a compaction that cuts a turn in half, and reports them as one.
- Events past the age or size limit are gone, and the report says how many.
- A turn that was under way when collection began, or began again after an erase, is only there from
  that point on. The report counts such turns (`turnsPartlyCollected`). One that ended before the chat
  learned that it is collected again is missing whole, and nothing counts it.
- TrajectDB's `ANALYZE CACHE` isn't used. Run it yourself only on synthetic spans or on spans you allowed
  Observe to export. It can't see the fingerprints.

Run the checks with a real Pi-Bolt and a stand-in model, against ledgers written by hand:

```sh
node config/scripts/pi-bolt-probe/run-trace-cost-checks.mjs <pi-bolt program>
```

## Beside a chat's checks

When an agent finishes a request, the host looks up that turn in the chat's own collection and puts
its event IDs beside the checklist (`chat-turn-trace.ts`): the turn's end and its failed calls. That
is an observation. It never passes a check and never clears a warning. With Observe off, the card
says that only the chat's own record is known. It calls the record of a turn incomplete when
collection began during that turn, when a limit removed events since the turn began, or when the
turn's end hasn't arrived. An erase leaves the IDs in rows already written to
the chat, where they no longer lead to anything.

## Export to TrajectDB

```sh
quirky trajectory-store enable --port 27318 --program /path/to/trajectdb
quirky observe enable --project my-app --export-to trajectdb
```

The [store](trajectory-store.md) can be set up before or after the grant, on the same host. Observe's
database stays the record, and it is the queue too: each store has a position in it, so nothing is
copied while it waits. An event counts as `accepted` once that database has it. It counts as `sent`
once TrajectDB answered. No chat, tool or hook waits for TrajectDB.

### What it holds

One trace for each attempt, with one span for each model request, tool call, child agent and so on. A
later event of the same work replaces its span, so each call has one row. Trace and span IDs are hashes
of the collection, run, attempt and span, the same after a restart.

| To find                     | Use                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------- |
| Agent, model and tool spans | `kind` (`AGENT`, `LLM`, `TOOL`) or `gen_ai.operation.name`                          |
| What a call came from       | `parent_span_id`: the model request, and above that the attempt                     |
| A retry                     | `quirky.retry_of`, the span ID of the call it repeats, and a link                   |
| A fork, reset or child      | `otel.links` with `quirky.link`, to the agent span of the other attempt             |
| How it ended                | `status`, and `quirky.outcome` for cancelled, interrupted or timed out              |
| A call that was blocked     | `quirky.executed` = `no`, and an `intervention` span under it                       |
| Usage                       | The token columns. Input includes both caches, and output includes reasoning        |
| Something nobody knows      | The attribute's name with `.unknown`, which holds the reason. Never a zero          |
| Gaps in one span            | `quirky.coverage` and `quirky.missing`                                              |
| Where it belongs            | `project_id`, `conversation_id`, `quirky.branch`, `.turn`, `.sequence`, `.snapshot` |

A replayed model answer has its counts under `quirky.replayed`, so they aren't added up again. TrajectDB
guesses a cost from the model name when it gets none, so trust `cost_usd` only on a span whose
`quirky.cost.currency` is `USD`. It is the whole cost when `quirky.cost.quality` is `reported` or
`estimated`. A `partial` one is what was known while the answer still came in, and stays if its end
never did. Spans hold no message, tool argument or path, only what [Observe keeps](#what-is-kept). Attempts
from before a grant changed are in another collection, so a link can't reach them.

```sql
SELECT name, status, parent_span_id FROM spans
WHERE attributes->'service.name' = 'quirky-observe' AND tool_name = 'bash' AND status = 'ERROR'
```

### When something goes wrong

| Case                                 | What happens                                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| TrajectDB is off, or Quirky restarts | Events wait in the history and go out later                                                        |
| The history is full                  | The oldest events go first and count as `never sent` if TrajectDB lacked them                      |
| 429 or 503                           | Quirky waits as long as `Retry-After` says, from 1 second to 1 hour                                |
| TrajectDB was away and is back       | Quirky sends at once, also the first time a call was cut off. A reconnect ends no other wait       |
| Another failure                      | It tries again after 30 seconds, then twice as long each time, up to an hour                       |
| The same batch fails 8 times         | It counts as `never sent` and the rest goes on. This doesn't apply while TrajectDB is away or busy |
| You erase during a wait              | The deletion goes out at once. New events still wait                                               |
| No answer, but TrajectDB kept it     | Before each write Quirky asks which spans TrajectDB has, and sends only what is missing or older   |
| It took part of a batch              | Quirky asks which spans are missing and counts them as refused. It sends none of the batch again   |
| It calls a batch malformed           | Quirky halves the batch until the bad span is alone, and counts that one as refused                |
| It holds 20,000 spans from Observe   | New spans count as refused. Those it holds are still completed                                     |

The event that says how an attempt began outlives the size limit for as long as anything else of the
attempt is held. A later write of the agent span would otherwise lose its start and its fork link. The
age limit removes it like any other.

TrajectDB 1.13.2 never answers 429 or a partial success by itself. A proxy does it in the checks.

`trajectdb-trace-export.ts` depends on what we measured on that version: of two writes of one span, the
one with the higher `_version` stays, in either order. A `DELETE` by collection takes effect at once. A
write that Quirky gave up on can still be committed after it, and a deleted span can be written again.
So an erase deletes, checks that nothing is left, and shows as pending until no write that went without
an answer can land anymore. That is 15 seconds after the last such write, or after Quirky started,
because the process before it may have sent one. Then it deletes once more. Every 5 minutes at most,
Quirky also deletes spans that are past their age or belong to no collection it knows. TrajectDB can't
do that by itself for the role Quirky uses.

**A confirmed erase doesn't clear the disk.** No query returns the spans anymore, but TrajectDB's write
log keeps their bytes, redacted as they were. Delete its data folder to remove those too. An erase reaches the
data folder that is in use. It stays pending while TrajectDB is off, and it doesn't reach a folder that
you used earlier.

Run the checks with a real Pi-Bolt, a real TrajectDB and a stand-in model:

```sh
node config/scripts/pi-bolt-probe/run-trace-export-checks.mjs <pi-bolt program> <TrajectDB download folder>
```

## For producers

A Pi-Bolt or Pi Durable chat reaches Observe inside the host, through `observed-chat-collection.ts`. It opens the
same collection and gets the same checks and receipts as below, again for every delivery. The chat's
own process gets a key derived from the collection's, so it can't make Observe's fingerprints. An
agent that calls in from outside does this:

1. Call `traceObservation.open` with your `TrajectoryCapabilities` as `offer`. It returns the
   collection, the `scope` handles for project, host and session, and the agreed version.
2. Call `traceObservation.ingest` with that collection and up to 256 events. Use the handles
   exactly. Name another session or host in an attempt reference by its Quirky ID; it becomes the
   same handle that session got.
3. Read the receipt for each event. Don't resend one that is `rejected` or `skipped`. On
   `collection_closed` or `not_enabled`, drop what you have queued.

An event needs an `observedAt` inside the open collection. One from before it is refused as
`before_consent`, or `erased` if it is from before an erase, and one without a usable time as
`time_unproven`. The event has no Git branch, so with `--branch` the host checks the branch the
session is on at delivery. Send or drop what you have queued before a checkout.

## Erasing

An erase first records what to delete and closes access, then asks each store that ever got the data.
The host's own database is one of them (`quirky.host`). A store shows as pending until it confirms,
including one that is offline or no longer connected, and is asked again after a restart.
The host's copy is confirmed once its file is rebuilt, because SQLite can keep copies of deleted rows.
The events go in steps, and the host goes on with its chats in between. At the default limit that takes
a second or two. A history of hundreds of megabytes can take half a minute, and the erase then shows as
pending meanwhile. Two parts can't be split, and each can hold up the whole host for a few seconds with
a file that large: burying the erased events at the start, and rebuilding the file at the end, which
also copies what other grants keep in it.
Tombstones refuse an erased event that is sent again. They hold a keyed hash and no content.

A plugin that reads [work evidence](../readme/plugin-sdk.md#work-evidence) is a store too, such as
`plugin:quirky.evaluations`. This host knows it once the plugin has asked for the first time since the
host started. The host can't call it, so the plugin says each time which collections it still has. An
erase is confirmed when it no longer names them, and stays pending while the plugin is off. Without the
grant's `--export-to` it gets no trace, and learns only that there is one it may not see.

A store implements `TraceStoreAdapter` and is connected with `connectStore`. It gets sanitized events
with a `retainUntil` time, and a purge notice with collection IDs only. It must confirm only when its
queue and copies are gone, and refuse those collections from then on. One whose files keep deleted bytes
sets `keepsDeletedBytes`, and the status passes that on.

Erasing does not change the chat, its transcript or the ledger.
