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
`--out config/scripts/harness-benchmark/fixtures/pipeline-exercise`. Never edit it by hand.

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

## Tasks

| Task               | What it needs                                                            |
| ------------------ | ------------------------------------------------------------------------ |
| `bug-fix`          | Read an image header that the parser rejects                             |
| `shared-interface` | Add an argument to a shared function and pass it from every caller       |
| `long-context`     | Collect 16 limits and three rules from seven documents (about 296 KB)    |
| `regression`       | Restore behavior that a later change lost                                |
| `clean-control`    | Find that the reported defect is not there, and change nothing           |

`corpus/corpus.json` pins each task's commit, files, snapshot digest, tools, budget, time limit,
files that may change, data access and number of checks. `verify-task-corpus.mjs` proves that each
task's checks reject the starting point and accept the reference work.

An attempt is verified when its acceptance checks pass, its regression checks pass and nothing else
changed. It is a first-pass success when that already holds after the first turn. If the public
check fails, the runner sends its output back once, and the report counts that as an intervention.

## Hidden checks

- A worker gets a copy of the pinned files, the prompt and the public checks. The runner searches
  all of it, the environment and the arguments for hidden checks, and refuses to start if it finds any.
- On a Mac, `sandbox-exec` stops a worker from reading any checkout of this repository or the
  scoring folder, and from writing outside its attempt. Live arms are unavailable without it.
- The checks run on a copy of the finished work, outside the workspace.
- Every hidden file carries a canary. If one appears in the conversation or the workspace, the
  attempt fails as `hidden-check-exposed`.

This repository is public, so a worker that can use the network could fetch a hidden check. Pi-Bolt
and Claude Code get no tool that can. Codex always has a shell, so only the canary would show it.

## Reading a report

- Unavailable and canceled attempts are not scored. Failed and timed-out attempts are.
- Arms never affect each other's denominators. A missing comparator only shows as unavailable.
- `model-matched` means the same model and effort. Every other live pair is `mixed-model`, and its
  difference cannot be put down to the harness. Codex does not say which model answered.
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

To add an arm, write an adapter like the ones in `arms/` and add it to `arms/arm-registry.mjs`.
