# Evaluations (`quirky.evaluations`)

Shows how pipeline runs went, across pipelines and definition revisions. It reads the run history
that [Pipelines](../pipelines/README.md) publishes and never changes a run, a workspace or an issue.

It shows **execution**: whether the stages finished, how long they took, who had to step in and what
the agents cost. A completed run is not proof that the change was correct, merged or kept.

## Build and package

The plugin builds on its own. Put a copy of the plugin SDK in `sdk/` (`quirky plugin create` writes
one into a new project), then run:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```

`quirky plugin pack` prints the release folder. Publish only its contents.

## Install

Evaluations doesn't ship with Quirky. Bundled plugins are installed into every profile and ask
everyone for approval, and this one is for people who maintain pipelines. Leave it out of
[`config/plugin-projects.json`](../../config/plugin-projects.json).

1. Install the release folder, or link this folder with `quirky plugin link` while developing.
2. In Settings → Plugins, approve Evaluations and choose its projects or folders.
3. Allow Pipelines to use the same projects. It needs a version that lists `quirky.evaluations` as a
   consumer of `runs.list`, `runs.get` and `runs.changes`. An older one still runs pipelines, and
   Evaluations says that access is missing.
4. Open **Evaluations** from Settings.

On a remote host, the plugin runs and stores its data there. A paired phone or another computer can
only read. Pausing and deleting need the desktop app on the host. On a headless host, disable the
plugin instead and delete its data folder.

The panel lists up to 150 runs and 50 revisions at a time so that a phone can receive them. The
counts cover every matching run, and the filters reach the rest.

## How runs are read

Every minute, and every 30 seconds while the panel is open, it:

1. reads `runs.changes` from the last event it stored. The end-of-feed `null` is never stored as a
   position.
2. reads `runs.list`: all of it the first time, after an expired position, every 30 minutes and on
   **Refresh**, otherwise the latest page. Late usage changes a finished run's cost without an
   event, so only the list shows it. An older run can take up to 30 minutes to update.
3. reads `runs.changes` again for runs that moved meanwhile, then `runs.get` for new details.

Events and the position are stored in one transaction, so a crash repeats a page and never skips
one. Runs are stored by project and run ID, and an older revision never replaces a newer one.

What Pipelines can't say stays visible:

- **Purpose.** A run shows "No purpose recorded" when whoever started it gave none, or when
  Pipelines has only version 1 of `runs.list` and `runs.get`, which has no purpose. Experiments
  (replay, optimization, shadow or any label this version doesn't know) are left out of the other
  numbers unless chosen.
- **Interventions** are settled decisions, except the system's own. Pipelines doesn't say whether a
  person or a coordinator agent settled one.
- **Cost** keeps its quality and currency. Missing charges make a total partial, never zero.
- **Details** are marked when a stage reaches the 50-record limit of version 1, when a run is larger
  than the 64 KiB a request can carry, and when Pipelines no longer returns it. Version 2 sends
  every record in pages, so neither limit applies to it.

## Stored data

Everything is in `plugin-data/quirky.evaluations/evaluations.db` in the Quirky profile: run
summaries, stage details (including redacted check diagnostics), event IDs and positions. It holds
no transcripts, briefs or credentials. Nothing expires on its own, and runs stay after Pipelines
deletes them.

- **Pause observation** stops all requests for a project and keeps its data.
- **Delete stored runs** removes one project's data and leaves it paused. Do this before you revoke
  a project's access, because the panel can't reach its data afterwards.
- To remove everything, uninstall the plugin, then delete `plugin-data/quirky.evaluations/`.

Experiments aren't stored yet. `src/records/records-schema.ts` has their tables, but it isn't in
`MIGRATIONS`, so only tests create them.

Pausing, disabling or uninstalling Evaluations doesn't affect Pipelines, which never calls it.

## Extending it

- `src/pipeline-run-client.ts` is the only module that knows the Pipelines contract. It asks for
  version 2 of `runs.list` and `runs.get` and falls back to version 1.
- Append to `MIGRATIONS` in `src/store/evaluations-db.ts` for new tables. Never edit a shipped entry.
- Each panel view is a function in `src/ui/` that returns elements for the data it is given.

### Experiments

An experiment runs a baseline and up to eight candidates on the same cases and decides from the
paired differences whether each candidate is good enough. No screen or job uses this code yet. Only
tests do, with a scripted launcher.

- `src/evidence/` holds the terms that every comparison shares: revisions, digests, intervals and
  verdicts. `src/experiments/` holds the plan, the trial ledger, the runner and the decision.
  `src/records/` stores them.
- A plan is frozen under a digest, and any change makes another experiment. Its `nature` stays on
  every verdict, so simulated results can't pass for measured ones. `openExperiment` refuses
  `measured` plans until there is a real launcher.
- `openExperiment` takes an operation ID. A repeat of the same request gets the same experiment, and a
  new ID always opens another one.
- `advanceExperiment` takes one step: it asks about sent trials, starts what may start, and stores
  one verdict per candidate at the end. Call it again after a crash. The request is stored before it
  is sent, and a lost answer is looked up under the same operation ID.
- A real launcher or scorer implements the types in `src/experiments/trial-ports.ts`. The runner
  relies on three promises: one operation ID starts at most one run, a refusal is saved under its
  ID, and an expired request never starts. Return null for a cost, time or score you don't know,
  never 0. A scorer can be asked for the same trial again, so a repeat must be safe.
- The runner stops a trial that passes its limits when it next looks, so running work can go over.
  A trial that had already ended by then still counts as stopped if it went over its time or cost.
  Every request carries the limits of its trial. A plan with `enforced` bounds opens only with a
  launcher that sets `enforcesLimits`, which promises that no trial can pass them between two looks.
- A trial is scored as soon as it ends. If its cost or time is still unknown or its cost is an
  estimate, the runner keeps asking for up to a day, and a verdict that depends on it waits. A
  launcher that knows no better reading will come says so with `isFinal`, and then nothing waits.
- A cost or time that stays unknown keeps its limit held. A completed trial with one may have broken
  that limit, so its pair is left out. An agent that never reports its cost can't win.
- A plan has at most 800 trials, because each step saves the whole experiment.
