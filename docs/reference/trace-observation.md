# Observe: agent trace events on one host

Observe lets the host keep [trajectory events](../readme/plugin-sdk.md#agent-trajectories) from one
agent in one project. It is off until a person turns it on. Until then the host creates no file and
refuses every event.

One agent sends events: Pi-Bolt, from the chats on the host that runs them. Its **Activity trace**
module must be on, and Observe must be on for the project. Either one alone collects nothing.

## Commands

```sh
quirky observe enable --project my-app            # one project and agent (pi-bolt unless --agent)
quirky observe status                             # grants, events, losses, exports, deletions
quirky observe history --project my-app           # the stored events
quirky observe stop --project my-app              # ends collection, keeps history
quirky observe erase --project my-app --yes       # deletes history, collection stays as it was
```

Add `--environment` for a paired server. The grant belongs to the host that holds the project's
files, and the CLI reaches the same methods there (`traceObservation.*`, capability
`trace-observation.v1`). Folder workspaces use `--project folder:<id>`. A project that is only on an
SSH host is refused, because its sessions can't prove who they are to this host.

There is no switch in the desktop settings and none on phones, and phones can't call these methods.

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
| `--export-to`     | Stores that may get a copy: `trajectdb`. None by default                                       |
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

A Pi-Bolt chat reaches Observe inside the host, through `observed-chat-collection.ts`. It opens the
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

A store implements `TraceStoreAdapter` and is connected with `connectStore`. It gets sanitized events
with a `retainUntil` time, and a purge notice with collection IDs only. It must confirm only when its
queue and copies are gone, and refuse those collections from then on. One whose files keep deleted bytes
sets `keepsDeletedBytes`, and the status passes that on.

Erasing does not change the chat, its transcript or the ledger.
