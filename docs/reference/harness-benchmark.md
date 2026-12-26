# Harness benchmark

[`config/scripts/harness-benchmark`](../../config/scripts/harness-benchmark) gives five pinned tasks
to stock Pi-Bolt, Claude Code and Codex, and judges the results with checks that no worker can see.

**There is no live baseline yet.** The stored run in `fixtures/pipeline-exercise` uses scripted
replies. It shows that the pipeline works and says nothing about how good an agent is.

## Run it

Replay the stored run. This needs no harness and no subscription:

```sh
node config/scripts/harness-benchmark/replay-harness-benchmark.mjs \
  config/scripts/harness-benchmark/fixtures/pipeline-exercise/run-records.json \
  --expect config/scripts/harness-benchmark/fixtures/pipeline-exercise/report.json
```

Run every task through the real Pi-Bolt 1.6.0 program with scripted replies. This is free:

```sh
node config/scripts/harness-benchmark/run-harness-benchmark.mjs --standin \
  --arm pi-durable=pi-durable --run-id pipeline-exercise \
  --binary pi-bolt-scripted=<path to pi> --out <folder>
```

If a task or the runner changes on purpose, write the stored run again with this command and
`--out config/scripts/harness-benchmark/fixtures/pipeline-exercise`, then
[export its baseline](#baseline-export) to `baseline.json` in the same folder. Never edit either by
hand.

Capture a live baseline. **This spends money**, only runs on a Mac, and does nothing without both
`--live` and `--max-cost-usd`:

```sh
node config/scripts/harness-benchmark/run-harness-benchmark.mjs --live --max-cost-usd 54 \
  --arm pi-bolt-a=pi-bolt:<provider>/<model A>@high \
  --arm claude-code=claude-code:<model A>@high \
  --arm pi-bolt-b=pi-bolt:<provider>/<model B>@high \
  --arm codex=codex:<model B>@high \
  --sign-in pi-bolt=<folder> --sign-in claude-code=<folder> --sign-in codex=<folder> \
  --price codex=<input>,<cached input>,<output> \
  --repetitions 3 --out <folder>
```

That is 60 attempts: 4 arms, 5 tasks and 3 repetitions. The task budgets add up to $4.50 for each
arm and repetition, so $54 lets every attempt start.

- An attempt's whole budget is set aside before it starts. If that would pass the ceiling, the
  attempt is recorded as canceled. An attempt whose cost is unknown is charged its whole budget.
- The ceiling is not exact. Pi-Bolt and Claude Code can overshoot an attempt's budget by the reply
  in progress. Codex has no spending limit, so only the time limit stops one of its attempts. Set a
  limit with the provider too.
- Each `--sign-in` folder must hold only that harness's sign-in. Make one by signing in with
  `PI_CODING_AGENT_DIR`, `CLAUDE_CONFIG_DIR` or `CODEX_HOME` set to it. The runner never opens the
  sign-in. After each attempt it removes the conversation that the attempt added.
- Claude Code keeps its sign-in in the macOS keychain, so its arm may also read the keychain folder.
  Signing in from inside the sandbox has not been tried yet with any harness.
- Keep each program in a folder of its own, because a worker may read the folder its program is in.
- `run-records.json` is saved after every attempt. Ctrl-C, `SIGTERM` and a closed terminal stop the
  worker and report the rest as canceled. If the runner itself fails, the attempts it did not reach
  are canceled with the reason `runner-stopped`.

## Tasks

| Task               | What it needs                                                         |
| ------------------ | --------------------------------------------------------------------- |
| `bug-fix`          | Read an image header that the parser rejects                          |
| `shared-interface` | Add an argument to a shared function and pass it from every caller    |
| `long-context`     | Collect 16 limits and three rules from seven documents (about 296 KB) |
| `regression`       | Restore behavior that a later change lost                             |
| `clean-control`    | Find that the reported defect is not there, and change nothing        |

`corpus/corpus.json` pins each task's commit, files, snapshot digest, tools, budget, time limit,
files that may change, data access and number of checks. `verify-task-corpus.mjs` proves that each
task's checks reject the starting point and accept the reference work.

An attempt is verified when its acceptance checks pass, its regression checks pass and nothing else
changed. It is a first-pass success when that already holds after the first turn. If the public
check fails, the runner sends its output back once, and the report counts that as an intervention.

## Hidden checks

- A worker gets a copy of the pinned files, the prompt and the public checks. The runner searches all
  of it, the environment and the arguments for a copy of a hidden file, its canary and its folder, and
  refuses to start if it finds any. `verify-worker-payloads.mjs` searches line by line, in CI.
- On a Mac, `sandbox-exec` confines a worker. It cannot read what is in the home folder, other
  disks, temporary folders or any checkout Git lists for this repository. The exceptions are its
  attempt, its sign-in and its program. It can write only to its attempt and its sign-in folder. Live
  arms are unavailable without this. System files stay readable, and so do file names and sizes
  outside the checkouts.
- The checks run the worker's own code, on a copy of the finished work. On a Mac that process is
  confined too. It can write only to its copy, and it has no network and no other programs.
- The output of a failed public check goes back to the worker only if it repeats no line of a hidden
  check. If it does, the attempt fails as `hidden-check-exposed`.
- Every hidden file carries a canary. If one appears in the conversation or the workspace, the
  attempt fails for the same reason.

`verify-worker-payloads.mjs` records what the runner gives each live harness for each task: the
workspace, the environment, the arguments, the prompt and the follow-up. It fails if any of it repeats
a line of a hidden check or of the reference answer.

- Some of those lines are in the pinned files or the public checks too, such as imports. Each one that
  gives nothing away is listed in `reviewed-answer-overlaps.mjs`. Every other one is a leak, wherever
  it is.
- It ignores a line with fewer than 16 letters and digits (16 characters other than spaces and quotes
  in an answer). It cannot see an answer that was put in other words.
- It plants every held-out line that it can recognize, and puts a hidden test title into the prompt and
  a public check. It fails if it misses one.
- The scripted arm is left out, because its replies are the reference answers.

`verify-worker-confinement.mjs` tests both sandboxes from the inside. On Linux nothing is confined,
so only the scripted arm runs there.

What remains open:

- This repository is public, so a worker that can use the network could fetch a hidden check. Pi-Bolt
  and Claude Code get no tool that can. Codex always has a shell, so only the canary would show it.
- A shell could also ask a macOS service to act outside the sandbox. That again concerns only Codex.
- A check and the work it tests share a process. Work written to cheat could interfere with a check
  while it runs, although it cannot carry what it sees back to the worker.

## Reading a report

- Unavailable and canceled attempts are not scored. Failed and timed-out attempts are.
- Arms never affect each other's denominators. A missing comparator only shows as unavailable.
- `model-matched` means the same model and effort. A served name may add only a release date to the
  chosen one. Every other live pair is `mixed-model`, and its difference cannot be put down to the
  harness. Codex does not say which model answered.
- Cost per success is what all scored attempts cost, divided by the verified ones. `at least` means
  that some attempts did not report their whole cost.
- Scripted and live arms are never compared.

## Records

[`run-records-v1.ts`](../../config/scripts/harness-benchmark/run-records-v1.ts) defines and validates
the export. It holds no prompts, output, paths or names. An importer can rely on these:

- `recordId` is the same for the same attempt of the same run, so a second import is a duplicate.
- `snapshotDigest` names the files a worker started from. `configurationDigest` names everything
  that decides how an arm behaves.
- `recordDigest` covers everything except `observation`, which holds the times.
- A scored attempt on a live-evidence arm only exists in a live run; the reader refuses it
  otherwise. An arm with no adapter is recorded as synthetic, never live.

## Baseline export

A baseline is the part of a finished run that may leave the machine. Changes to a configuration are
compared with it. **No live run has been captured, so the real baseline does not exist yet.** The stored
`baseline.json` comes from the scripted run.

```sh
node config/scripts/harness-benchmark/export-harness-baseline.mjs <run-records.json> --out <baseline.json>
node config/scripts/harness-benchmark/read-harness-baseline.mjs <baseline.json> [more baselines] \
  [--expect <report.json>] [--same-as <baseline.json>]
```

[`baseline-export-v1.ts`](../../config/scripts/harness-benchmark/baseline-export-v1.ts) defines it. The
corpus, run, arms and records are the ones described above, unchanged. The export adds:

- `baselineDigest`, which covers everything except the fields that `observationFields` names. Two
  baselines are equal when these digests are. `observationDigest` covers the times.
- `withheld`, which names each arm and record that was held back and why. A record leaves whole or
  not at all, because its digest covers all of it.
- `coverage`, which counts the planned, scored, exported and withheld attempts of each arm. The
  first two match the report of the run, withheld attempts included. The report of a baseline leaves
  out an arm with a withheld attempt, because its rates would have another denominator than the run's.

| Withheld because         | Meaning                                                                |
| ------------------------ | ---------------------------------------------------------------------- |
| `field-not-portable`     | It holds a field or a setting that `portable-baseline-fields.ts` lacks |
| `value-not-portable`     | A value looks like a secret, an email address or a path on a machine   |
| `held-out-answer`        | A value repeats a line of a hidden check or a reference answer         |
| `configuration-withheld` | The configuration of its arm was withheld                              |

- Nothing is written if the run records are invalid, if the corpus, run or arm ids cannot leave, or
  if the tasks changed since the run. Export from the checkout that ran it.
- A failed attempt is not withheld, not even as `hidden-check-exposed`. Its record holds no answer.
- The reader refuses a changed baseline and any version but its own. The version is the major version,
  and every change of shape gets a new one. The digests show changes. They are not signatures.
- `importBaseline` in `baseline-import.ts` goes by `recordId`, so a second import adds nothing. It
  refuses the whole baseline if a known attempt has another result, or if a known run has other tasks,
  settings or arm configurations.
- A withheld attempt and a full copy of it count once, and the full copy is kept. So a run can be
  exported again after a setting is allowed. Only their arm and status can be compared.
- Secrets are recognized by the formats in `crash-report-redaction.ts`. One without a known format,
  such as a bare random string, is not recognized. Read the ids and model names before sharing.
- Names are short tokens, but a person's name in an arm id, a run id or a model name is not recognized.
- These are offline tools. A lint rule keeps the app from importing anything in this folder, and the
  packaged app leaves `config/` out.

To add an arm, write an adapter like the ones in `arms/` and add it to `arms/arm-registry.mjs`. Add its
settings to `portable-baseline-fields.ts` once you know that they may be shared.

## Fault trials for the native harness

[`config/scripts/pi-durable-prototype/fault-trials.json`](../../config/scripts/pi-durable-prototype/fault-trials.json)
freezes the deterministic fault cases (generation, external write, CI wait, approval, child, stop,
input, owners and the seeded kill sweep) with a digest of the whole manifest. A unit test
recomputes it from the case modules; changing a case, its options or an expected library violation
without re-freezing fails the build instead of silently moving the goalposts. The
`Pi Durable prototype` workflow plays the frozen trials with the deterministic stand-in provider on
Actions, at the published revision and seeds. Their outcomes are pipeline evidence only: a pass
says the guards held under those faults, and no trial here is a live agent result.
The runner binds every report to that digest, the seeded sweep count and the source revision it
ran at, and records coverage against every frozen trial. The summary step of the
`Pi Durable prototype` workflow refuses a report whose digest, revision, coverage or denominators
do not match, or whose guarded trials report any safety violation (lost approved input, duplicate
mutation, unauthorized replay, overlapping writers, unreported unknown); a partial filtered run is
pipeline evidence only and never passes that gate, and the checker recomputes every denominator
from the recorded trials instead of trusting the report. Trace replay through the FAB-142 exporter
(`DurableTraceExport` in `src/main/pi-durable/durable-trace-export.ts`) is explicitly unsupported
by these trials and counted as a gap in every report: the prototype worker emits no host chat
frames, and feeding the exporter from final views would reconstruct history that was never
committed. Committed-events replay is instead exercised at the exporter seam in
`src/main/pi-durable/durable-trace-export.test.ts`.

Workflow contracts: `Pi Durable prototype` (`.github/workflows/pi-durable-prototype.yml`, job
`qualify`) publishes `recovery.json`, `recovery-electron.json` and `summary.md` in the per-OS
`pi-durable-results` artifact. `Harness benchmark` (`.github/workflows/harness-benchmark.yml`, job
`pipeline-exercise`) publishes `run-records.json`, `report.json`, `baseline.json` and
`work-evidence.json` in the per-platform `harness-benchmark-pi-bolt` artifact.

## In Evaluations

```sh
node config/scripts/harness-benchmark/export-work-evidence.mjs <baseline.json> [more baselines] --out <work-evidence.json>
```

It writes the attempts of one or more baselines for **Import benchmark results** under
[Verified work](../../plugins/evaluations/README.md#verified-work) in Evaluations. Attempts at one task with
the same configuration and repetition are tries of it, also when they come from several runs. Withheld
attempts keep their place with everything about them unknown.
A baseline given twice counts once, and one that gives a known attempt another result is refused
whole.
