# Observe: agent trace events on one host

Observe lets the host keep [trajectory events](../readme/plugin-sdk.md#agent-trajectories) from one
agent in one project. It is off until a person turns it on. Until then the host creates no file and
refuses every event.

One agent sends events: Pi-Bolt, from the chats on the host that runs them. Its **Activity trace**
module must be on, and Observe must be on for the project. Either one alone collects nothing.

## Commands

```sh
quirky observe enable --project my-app            # one project and agent (pi-bolt unless --agent)
quirky observe status                             # grants, stored events, pending deletions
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
| `--export-to`     | Connected stores that may get a copy. None by default                                          |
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
Tombstones refuse an erased event that is sent again. They hold a keyed hash and no content.

A store implements `TraceStoreAdapter` and is connected with `connectStore`. It gets sanitized events
with a `retainUntil` time, and a purge notice with collection IDs only. It must confirm only when its
queue and copies are gone, and refuse those collections from then on.

Erasing does not change the chat, its transcript or the ledger.
