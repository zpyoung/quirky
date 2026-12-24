# Ownership lookup pilot

Find out who already owns a behavior before you write a second version of it. The pilot covers five
behaviors that Issues, Pipelines and Workstreams share. It's a static map, a read-only lookup and one
command. There is no service, bot or database.

A mapping isn't a task assignment, a merge permission or an approval.

## What is mapped

[`config/ownership-map.json`](../../config/ownership-map.json) holds the map. The plugin SDK has the
lookup and sample cases, not this map. Each entry
names one writer, the operation others call, the known readers, the rules to keep and what a reviewer
confirms.

| Mechanism                         | Writer                                                         | Read through                           |
| --------------------------------- | -------------------------------------------------------------- | -------------------------------------- |
| `issues.reviewed-launch`          | Issues, `workflow-launch-reconcile.ts`                         | Nothing published                      |
| `pipelines.launch-receipt`        | Pipelines, `run-store.ts` and `worker-providers.ts`            | `quirky.pipelines` `operations.get@1`  |
| `workstreams.workspace-lease`     | Workstreams, `scope-lease-ops.ts`                              | `quirky.workstreams` `scope.acquire@1` |
| `workstreams.approval-settlement` | Workstreams, `workstream-decisions.ts` and its withdrawal file | `quirky.workstreams` `scope.changes@1` |
| `pipelines.stage-advance`         | Pipelines, `stage-transitions.ts`                              | `quirky.pipelines` `runs.get@1`        |

The lease also lists the host's `plugin-execution-leases.ts` as a writer. Workstreams checks its own
claims, and the host refuses a workspace that any plugin's lease already holds.

When a launch reply is lost, Issues keeps the intent and Pipelines alone says whether the run exists.
Issues asks under the same operation ID. A retry loop that launches again skips that check. See
[recovery guarantees](recovery-guarantees.md) for the write order.

Two neighbors aren't mapped as behaviors of their own, so their names answer `unmapped`:

- Manual starts in [work-intents.ts](../../plugins/issues/src/work-intents.ts). The file is still listed
  as a consumer of the Pipelines receipt, because it asks for it and starts again under the same
  operation ID when the answer is `missing`.
- The Workstreams receipt lookup for its own launches, which is also called `operations.get`.

## Review a plan, then its diff

1. Describe the plan as a JSON array. Name the behavior by its mechanism ID or an alias in the map.

   ```json
   [
     {
       "id": "issues-retry",
       "behavior": "lost-launch-recovery",
       "paths": ["plugins/issues/src/workflows/launch-retry.ts"],
       "contracts": [],
       "newMechanism": null
     }
   ]
   ```

2. Before work starts, run `node config/scripts/ownership-review.mjs --plan plan.json`.
3. Before merging, add `--head <branch>`. Changed files outside the plan are judged together as
   `unplanned`, then listed one by one with a note on each that no mapping covers.
4. Settle anything reported as a second writer, stale, ambiguous, unmapped or new with a person.
5. Read the files behind `unlisted_paths`. The plan names a behavior and also has files that neither the
   map nor an exception lists, so a second version could be wired into the existing one.

The command reads the map and the owners' files from the merge base, so a branch can't approve its own
exception. It reads commits only, not uncommitted files. It always exits 0 after a report, and nothing
in CI, a hook or a plugin calls it. To turn the pilot off, don't run it. A consumer passes `map: null`.

## Keep the map honest

Each entry records the SHA-256 of its writer's files. Any edit, rename or deletion makes the entry
stale, and a stale entry can't support a review. To review it again, read the code, then:

1. Correct the paths, readers and rules. Keep the mechanism ID.
2. Replace the digests with `git show <commit>:<path> | shasum -a 256`.
3. Set the map's `sourceRevision` to that commit and raise its `revision`.
4. Raise the entry's `revision` if its behavior, contract or rules changed. That expires its exceptions.

To accept a second implementation, add an entry to the mechanism's `exceptions` with its exact files,
the reason, who approved it, the commit and the mechanism's current revision. The map has none today.

Raise the map's `revision` for every change, including an added or removed exception. A stored review
is tied to that number, so it would otherwise outlive the change.

## First results

Run on 24 December 2026 at `e9ddd576` by the agent that built the pilot, not by an independent reviewer.
Treat the numbers as a check of the mechanism, not as proof that it helps people.

| Measure                                                     | Result                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| Lost-launch plan with retry loops in Issues and Pipelines   | Both reported as second writers, with the same mechanism  |
| Four controls: writer, consumer, similar name, new behavior | No false objections                                       |
| The same retry loops in a diff with no behavior declared    | Both missed                                               |
| The Pipelines loop wired into `worker-providers.ts`         | Reported as the writer, with `unlisted_paths`             |
| 134 earlier commits, by changed files only                  | 5 edit a mapped writer, 6 touch only readers, 123 neither |
| Command time for one plan                                   | 0.1 seconds                                               |
| Reviewer time                                               | Not measured                                              |

Those 5 commits landed within two days. Each would have made an entry stale, so expect to review
entries again often. If that costs more than it saves, narrow the digest before adding more entries.

**Decision:** don't add a live agent yet. The declared cases don't need one. The gap is a duplicate that
nobody declares, which an agent might catch, but there's no evidence yet of how often that happens.
Reconsider after people have used the command on real plans and recorded what it missed, what it
objected to wrongly and how long the review took.

## Limits

- The map covers one repository member. Ask once per member.
- Paths are exact. The lookup doesn't expand globs.
- Freshness covers the writer's files only. A renamed consumer isn't noticed, so its new path reads as
  `competing` or `unmapped` until someone corrects the list.
- A second version written inside a listed file reads as `writer` or `consumer`. Only the diff shows it.
- An exception covers files, not their later contents.
- There is no desktop or mobile screen. The answer is plain data, so a later one can show it on either.
