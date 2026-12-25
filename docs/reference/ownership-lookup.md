# Ownership lookup pilot

Find out who already owns a behavior before you write a second version of it. The pilot covers five
behaviors that Issues, Pipelines and Workstreams share. It's a static map, a read-only lookup and one
command. They need no service, bot or database.

The optional [Ownership plugin](../../plugins/ownership/README.md) uses the same map and lookup. It adds
saved plans and decisions, standing rules, questions to owners and a gate you can turn on per domain.

A mapping isn't a task assignment, a merge permission or an approval.

[Quirky's own plugins](../../plugins/README.md) lists every plugin's responsibility, private store and
prohibited imports, and the CI checks for them.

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

Heimdall objectives can use the same map to check a plan and its finished diff. That is off by default;
see [Ownership review](./heimdall-watcher.md#ownership-review).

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

## Replay with owner agents

The plugin replays the cases above in
[`ownership-pilot-replay.unit.test.ts`](../../tests/e2e/ownership-pilot-replay.unit.test.ts), first
with owner agents off, then on. **The owner is a script**, so its catches, answer time and cost show that
the plugin counts correctly. They don't show that real agents help. No live agent ran and no person
reviewed the results.

| Measure on five fixture changes           | Agents off  | Scripted agents on       |
| ----------------------------------------- | ----------- | ------------------------ |
| Known duplicates found                    | 1 of 2      | 2 of 2                   |
| Wrong objections to clean changes         | 0 of 3      | 1 of 3                   |
| Agent sessions started                    | 0           | 12                       |
| Time to an answer                         | None needed | 3 minutes, set by script |
| Cost                                      | None        | $0.012, set by script    |
| Time for one check, on a small repository | 0.4 seconds | 0.4 seconds              |

The extra catch is the duplicate nobody declared. The extra objection is a similar name that the script
mistakes for a duplicate. The 12 sessions come from asking each owner about the plan and again about the
diff, because the files changed in between. Expect that overhead before you turn consultation on.

Consultation ships off. The plugin refuses to turn it on until you have reviewed five checked changes.

[`ownership-restart-pilot.unit.test.ts`](../../tests/e2e/ownership-restart-pilot.unit.test.ts) covers a
restart after a launch but before its reply, with the real Issues engine, Pipelines and Workstreams
code. Recovery finds the first run and starts no second one. A second retry loop with its own operation
ID is refused while it targets the same workspace, and starts a duplicate run in another one.

## Limits

- The map covers one repository member. Ask once per member.
- Paths are exact. The lookup doesn't expand globs.
- Freshness covers the writer's files only. A renamed consumer isn't noticed, so its new path reads as
  `competing` or `unmapped` until someone corrects the list.
- A second version written inside a listed file reads as `writer` or `consumer`. Only the diff shows it.
- An exception covers files, not their later contents.
- The command has no screen. The Ownership plugin has one, which phones can read but not change.
