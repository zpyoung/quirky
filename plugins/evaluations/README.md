# Evaluations (`quirky.evaluations`)

Shows how pipeline runs went, across pipelines and definition revisions, what became of the issues
they worked on, and keeps reviewed [datasets](#datasets) for testing reviewers and agents. It reads
the run history that [Pipelines](../pipelines/README.md) publishes and never changes a run, a
workspace, a pull request or an issue.

**Execution** says whether the stages finished, how long they took, who had to step in and what the
agents cost. A completed run is not proof that the change was correct, merged or kept.
[Delivery outcomes](#delivery-outcomes) is about that, and is off until you turn it on.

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
   Evaluations says that access is missing. Making cases from runs also needs `runs.snapshot`,
   `runs.evidence` and `artifacts.get`. Delivery outcomes also read `runs.snapshot` and
   `runs.evidence`, and `lookup` of [Issues](../issues/README.md).
4. Open **Evaluations** from Settings.

On a remote host, the plugin runs and stores its data there. A paired phone or another computer can
only read. Pausing, deleting, and recording or correcting outcomes need the desktop app on the host. On a headless host, disable the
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

## Delivery outcomes

**Outcomes** answers what a completed run can't: which issues stayed fixed, and what each of those
successes cost. Turn it on for a project by saving a **success rule** there. Until then nothing extra
is asked for or stored. Version 1.2.0 asks for two new permissions, reading pull requests and
receiving their events, so Quirky asks you to approve the plugin again.

### When an issue counts as a success

| Outcome   | Meaning                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------- |
| Confirmed | Delivered, meets the rule, and a person looked after the window ended and found no problem         |
| Failed    | Reverted, reopened, corrected or a regression inside the window, or rejected, closed or abandoned  |
| Pending   | A run or pull request is still open, or the window hasn't ended                                    |
| Unknown   | Something is missing: a delivery, a CI result, an independent review, or the look after the window |

The rule sets the window (7 or 30 days from the last delivery), whether CI and an independent review
must pass, and optionally a quality bar, an hourly rate for human time and a total that includes
experiments. Every change is a new version and the earlier ones stay. The report uses the newest.

A problem after the window is shown but doesn't change the outcome of that window. A later pull
request, commit or run for the same issue is not taken as corrective work: a person has to say so.
A merge says nothing about deployment or production.

### Where the facts come from

| Fact                                                            | Source                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Runs, their cost, whether an agent started, verification        | Pipelines, `runs.*`                                                         |
| The issue a run was started for, commits, reviews, pull request | Pipelines, `runs.snapshot@2` and `runs.evidence@2`                          |
| Pull request state, CI and merge                                | The host's `pullRequest.observed` event, while the desktop app refreshes it |
| Revert                                                          | A merged pull request seen that way whose text says it reverts another      |
| Pull request state 1 hour, 7 days and 30 days after the merge   | The host's `repositoryReviews.inspect`                                      |
| Issue open again                                                | `lookup` of Quirky Issues, at the same times                                |
| Everything else                                                 | A person, with the time, a note and optionally a link                       |

**Not collected automatically**, because no contract offers it: reviews and requested changes on
GitHub or GitLab, corrective work, linked regressions, reverts Quirky hasn't seen, reopened issues in
other trackers, deployment and production health, human minutes, and referee, reset or verification
charges made outside a run. The panel lists these too. Evaluations never calls `gh` or a tracker.

A merge counts from when Quirky first saw it, because the event has no time. The later checks run in
the plugin's job. Each is saved before it asks, so one that a restart cut short is made again, and one
that was due while Quirky was closed is made at the next start. After 6 attempts without an answer it
is marked as given up.

### Linking work to issues

Runs link to the issue they were started for, and pull requests to their runs or to the one known
issue that their branch or title names. When several match, or only the description mentions an
issue, the link waits under **Links to settle** and counts for nothing. One issue can have several
runs and pull requests. A pull request that only an experiment made is no delivery, and neither is one
titled `Revert "…"`. A person can link, unlink or take back anything; that adds an entry and never
removes one, and a source can't undo it later.

### What a success costs

The report covers issues whose first live run started in the chosen period, and counts each whole.

- **Delivery cost** is every live run up to the end of the window, with abandoned attempts and fixes,
  plus referee, reset, verification and other charges recorded for the issue. It is divided by the
  distinct confirmed issues.
- A charge counts once by its run or operation ID, also when several issues share it. A later amount
  for the same operation replaces the earlier one.
- Replay, optimization, shadow and validation are never part of it and never add an issue. The rule
  can add a second total that includes them.
- Amounts are whole millionths, added per currency and never converted.
- A missing charge, a run that is still going or an issue without an outcome makes the figure "not
  final". Without a confirmed
  success there is no figure.
- The quality bar compares successes with issues. Cost never affects it.

## Datasets

A case is work to do, plus hidden tests that judge it. **Datasets** lists the cases of a project
and holds everything a person does with them.

1. **Add a case.** Import a JSON file (the format is
   [`src/dataset/evaluation-case.ts`](src/dataset/evaluation-case.ts)), add the built-in cases, or
   open a run and choose **Make a case**. From a run, the brief, acceptance criteria, starting commit
   and diff of one hand-over become the work. You supply the tests and labels in a
   `quirky.evaluation-answers` file. This needs version 2 of the Pipelines run contract, with
   content still kept for the run.
2. **Run checks.** They rebuild the repository and compare it with the recorded tree, look for
   answers that a participant could find, and run the hidden tests. A faulty case must fail exactly
   the checks its defects name, and its reference solution must pass. A clean control must pass.
3. **Review.** Read the case and admit or reject it. Only the desktop app on the host can.
4. **Freeze partitions** by issue family.

A case revision never changes. A correction is a new revision that needs its own checks and review.

### Who sees what

| Material                                                                     | Participant | Search, proposer, referee | Evaluator |
| ---------------------------------------------------------------------------- | ----------- | ------------------------- | --------- |
| Requirements, repository, change under review, environment                   | Yes         | Development cases         | Yes       |
| Pass or fail and failed check names                                          | No          | Development cases         | Yes       |
| Title, family, label, hidden tests, defects, reference solution, test output | No          | No                        | Yes       |

Code enforces this, not convention:

- **Workspace.** A participant gets a new Git repository in a temporary folder, with one commit for
  the base and one for the change. It has no remotes, shared objects or other history. The base of a
  real repository is copied as files, so upstream history and the path of the checkout stay behind.
  Links that lead out of it are refused.
- **Disk.** Hidden tests are written out only while they run. That is refused while any participant
  workspace is open, and no participant workspace opens while they are there. Whoever runs a
  participant must stop its agent before closing or submitting its workspace.
- **Database.** For a private case, the work, answers, title, family, label, checks, notes and
  results are encrypted. Its random ID, status, partition, content digest and whether its checks
  passed are not. The key is in the system's secret store through the `secrets` contract. Without a secret store, as on many headless
  hosts, private cases are refused. They are never stored in the clear.
- **Submissions.** A new repository reads the changed files, so nothing in the participant's own Git
  data runs.
- **Results.** `DatasetExperiments.searchFeedback` is the only result a search can read. It answers
  for development cases, under random task IDs, and says nothing about the other partitions.
- **Panel.** A paired phone or another computer sees only how many cases there are in each state.

What it can't stop: an agent that runs as the same system user has the user's rights. It could ask the
system's secret store for keys or read another program's memory, and submitted code runs without a
sandbox beside the hidden tests, so it could forge a result. Run untrusted participants in a
container or as another user.

Tests judge behaviour, so any correct fix passes. A crash, timeout or incomplete report is **no
result**. It never counts as a pass or a failure.

### Partitions

- **Development** is for trying ideas. A search sees nothing else.
- **Validation** compares one fixed shortlist.
- **Holdout** tests one final candidate from that shortlist.

A freeze is refused when cases in different partitions share an issue, pull request, run or artifact,
or are nearly the same, also after renaming. Earlier frozen revisions count too. A family can't move to
a more protected partition. When a search starts after validation or holdout results exist, those
cases are retired: they, their family and copies of them can only be used for development, and the
next round needs new ones. Only the newest freeze can start an experiment.

A set with an empty partition, a family without both a faulty case and a clean control, published
answers, or a holdout below 3 families, 5 faulty cases and 5 clean controls is marked
**exploratory**. That size is a floor against obvious overclaiming, not proof of statistical power. A
release claim is blocked by a too small, published, exposed, changed, unverified or untested holdout.

### Built-in cases

`src/seeds/` has a faulty case and a clean control for each of these:

| Family                          | Defect                                                     |
| ------------------------------- | ---------------------------------------------------------- |
| `issue-1011-empty-verification` | Nothing was tested, and the change counted as verified     |
| `issue-1012-stale-completion`   | A late result moved a replacement run on                   |
| `issue-1013-unknown-git-state`  | A commit or status that Git couldn't read counted as clean |

All six are **synthetic**: small repositories written for this purpose. Each defect was reproduced in
the native pipeline code of the time, and the case records the commits. The original GitHub issues
are deleted.

**The answers to all six are public**, because they are committed to this repository: hidden tests,
labels, defects and reference solutions. Any agent with a checkout of Quirky can read them, and
models may be trained on them. Quirky records that on the cases and on private imports that are
nearly the same as one. They are good for development and for trying out the tools, and can never
support a release claim. Never commit a private holdout to a repository.

### Removing sensitive text

- **Redact** adds a revision without the text and erases the earlier ones, also when only an
  earlier one or a note holds it.
- **Withdraw** erases the whole case.

Both overwrite the text in the database, keep digests, provenance and history, and can't be undone.
Experiments that used the case are marked as impossible to repeat. **Delete stored runs** doesn't
touch datasets.

Bases from a repository need a Git worktree of it on the same computer. Folder workspaces and remote
hosts can't supply one, and the panel says so. A case that carries its own files works everywhere.

## Stored data

Everything is in `plugin-data/quirky.evaluations/evaluations.db` in the Quirky profile: run
summaries, stage details (including redacted check diagnostics), event IDs and positions, and the
[datasets](#datasets) you add. With delivery outcomes on, it also holds issue IDs, pull request
addresses, titles and branches, review verdicts, and what people recorded, with their names. The text
of a pull request is searched for issue IDs and not kept. Run history holds no transcripts, briefs or credentials. A case made
from a run holds that run's brief, criteria and diff, as Pipelines redacted them. Nothing expires on
its own, and runs stay after Pipelines deletes them.

The key for private cases belongs to the installed plugin. If you install Evaluations from another
source or lose the system's key store, private cases can't be read again. Keep their files.

- **Pause observation** stops all requests for a project and keeps its data.
- **Stop following outcomes** stops collecting them and keeps what is there.
- **Delete stored runs** removes one project's runs, success rules and delivery outcomes, including
  what people recorded, and leaves it paused. Do this before you revoke
  a project's access, because the panel can't reach its data afterwards.
- To remove everything, uninstall the plugin, then delete `plugin-data/quirky.evaluations/`.

Pausing, disabling or uninstalling Evaluations doesn't affect Pipelines, which never calls it.

## Extending it

- `openDatasets` in `src/dataset/dataset-commands.ts` gives an experiment everything it needs:
  `experiments.register`, `openWorkspace`, `scoreWorkspace` and `searchFeedback`. Give a participant
  only what `tasks` and `openWorkspace` return.
- `src/pipeline-run-client.ts` is the only module that knows the Pipelines contract. It asks for
  version 2 of `runs.list` and `runs.get` and falls back to version 1.
- `src/outcomes/issue-outcomes.ts` works out outcomes and `outcome-report.ts` the figures. Both are
  pure: they take the ledger's records, the runs, a rule and the time.
- `src/contracts/delivery-outcome-fixture.ts` runs collection, storage and report over
  `DeliveryRecord`s. Its four records are made up. When Pipelines publishes a fixture of real release
  records, map them to `DeliveryRecord` and pass them to `seed`.
- Append to `MIGRATIONS` in `src/store/evaluations-db.ts` for new tables. Never edit a shipped entry.
- Each panel view is a function in `src/ui/` that returns elements for the data it is given.
