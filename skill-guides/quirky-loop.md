---
name: quirky-loop
description: >-
  Use `quirky loop ...` to run an agent harness repeatedly in a worktree until a check command or
  evaluator condition says the work is done: create until-done, interval, or queue loops; list and
  inspect them; pause, resume (optionally granting more iterations), steer, edit, and stop. Use when
  the user says "quirky loop", "run the agent in a loop", "keep going until the tests pass",
  "babysit this PR every N minutes", or asks to queue several prompts for an agent in order.
---

# Quirky Loop

A loop sends one prompt per iteration to an agent in a terminal tab, waits for the agent to go idle,
then decides whether the work is done. The Quirky app owns the loop, so it keeps running after the
command returns and after its tab closes. Use the CLI as a **create → observe → adjust** cycle.

`QUIRKY` is a placeholder for the executable you resolved in the stub. Substitute it before running
commands; do not create a shell variable or run `QUIRKY` literally. Prefer `--json` when an agent
needs to read the result; it prints the standard Quirky CLI envelope. Every loop command requires a
runtime that advertises `loops.v1` and fails with `incompatible_runtime` otherwise, so update or
restart Quirky when you see that error.

## Create a loop

```text
QUIRKY loop create --agent <agent> [--worktree <selector>] [--name <name>]
  [--preset until-done|interval|queue]
  (--prompt <text> | --queue-item <text> ...) [--repeat-queue]
  [--every <minutes>] [--anchor from-end|wall-clock] [--session fresh|continue]
  [--handoff continue|handoff|evidence-only|clean|adaptive] [--handoff-file <path> ...]
  [--check <command>] [--check-timeout <seconds>] [--check-when every-iteration|on-claim]
  [--evaluator <condition>]
  [--max-iterations <n>] [--max-minutes <n>] [--max-cost <usd>]
  [--no-progress] [--protected-path <glob> ...] [--checkpoint-commits]
  [--ask-before-next] [--resume-at-reset] [--flow-queries] [goal flags] [--json]
```

`--worktree` defaults to the current worktree (or folder workspace). `--name` defaults to
`<agent> <preset>`.

| Preset                 | Prompt                                  | Pacing                                           | Session default |
| ---------------------- | --------------------------------------- | ------------------------------------------------ | --------------- |
| `until-done` (default) | `--prompt`, repeated                    | next iteration starts when the agent goes idle   | `fresh`         |
| `interval`             | `--prompt`, repeated                    | every `--every` minutes, measured per `--anchor` | `continue`      |
| `queue`                | one `--queue-item` per prompt, in order | when the agent goes idle                         | `continue`      |

- `--anchor from-end` (default) counts the interval from the end of the previous iteration.
  `wall-clock` follows a fixed schedule and skips a tick that lands mid-iteration.
- `--repeat-queue` restarts a queue after its last item; without it the queue ends the loop.
- `--session` overrides the preset's default. Fresh sessions start from the notes file and the
  iteration header, so write prompts that do not rely on earlier conversation.
- `--protected-path <glob>` is repeatable.
- Switches default to off and also accept `--switch=false`. Put positional ids before bare
  switches on `edit` so the id is not read as a switch value.

### Choose the done signal

The agent printing `LOOP_DONE` on its own line is only a claim. The loop completes when every configured signal passes:

- `--check <command>` runs on the loop's host (exit 0 is a pass). `--check-when on-claim` runs it
  only after the agent claims done; the default runs it after every iteration. `--check-timeout`
  is 1 to 600 seconds, default 300.
- `--evaluator <condition>` has an evaluator model judge the condition against the iteration.
- With both set, both must pass. With neither, only caps, pauses, and `stop` end the loop.

Prefer a machine-checkable `--check`. Add an evaluator for what a command cannot see, such as
"no tests were skipped or weakened".

### Give the loop a goal

With `--objective` the loop is Adaptive: the host measures a goal after each iteration and decides
what happens next. Without it, nothing about a loop changes.

| Goal       | Flags                                                          | Ends when                                         |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------- |
| `complete` | `--check`, `--evaluator` or `--rubric-file`, at least one      | every required signal passes                      |
| `improve`  | `--metric`, `--unit`, `--better higher\|lower`, `--min-change` | `--target` is reached; without one, a cap ends it |
| `maintain` | `--metric`, `--unit`, `--healthy-min` and/or `--healthy-max`   | a cap ends it; it never completes                 |

- `--metric <command>` must print one finite number and exit 0.
- `--constraint <command>` is repeatable. A result that breaks one never counts, however good the
  number is.
- `--sample-every <minutes>` is how often a healthy `maintain` loop measures again, default 60.
- `--rubric-file <path>` is a JSON rubric for a separate reviewer model. With `complete`, the result
  must pass it. With `improve` it is optional: when the metric doesn't change enough, the model
  compares the result with the best earlier version in a Git workspace. It never replaces the metric,
  the target or a constraint.
- `--rubric-assessor claude|codex` selects the separate judge a rubric runs on, explicitly.
  A judge must run without tools, seeing only the evidence the rubric names, and Claude is the only
  one that does today. A Codex loop needs `--rubric-assessor claude`: without it the host refuses
  the rubric rather than send its evidence to another provider unasked, and `--rubric-assessor codex`
  is refused for the same reason. The app's form asks for the same choice. An older host that cannot
  take the selection refuses the loop instead of dropping it.
- `--tradeoffs-file <path>` is JSON that names other numbers an `improve` goal measures. See
  [Compare results on several numbers](#compare-results-on-several-numbers).
- `--keep-output <path>` is repeatable. It names a file or folder to save with each kept result when
  git does not hold it.
- `--recovery ask|automatic` makes the loop go back when results get worse. See
  [Go back to an earlier result](#go-back-to-an-earlier-result).
- `--ask-before-reset` makes the loop wait for a person before it ends a session that is stuck and
  starts a new one. See [Ask before a fresh session](#ask-before-a-fresh-session).
- `--objective-file <path|->` takes the whole goal as JSON. It is the same JSON that
  `show --json` prints at `.result.config.adaptive`, so a goal can be copied between loops.
- `--exploration`, `--agents-file` and `--race` bring in other approaches and agents. See
  [More than one agent](#more-than-one-agent).
- `--require-limit cost|time`, `--max-resets`, `--max-concurrency`, `--reserve-cost` and
  `--reserve-minutes` set the loop's allowance and need a goal.
  `--max-resets` limits fresh starts: how often the loop may end a session early for a new session
  or another agent.

A rubric names its criteria and the evidence they are judged on. `role` is `mandatory`, `scored` or
`preference`, and `minimumScored` is how many `scored` criteria must pass. An artifact's `kind` is
`diff`, `test-report` (output of the checks), or `text` or `screenshot` with a `path`. A criterion
reads every artifact of the kinds in its `evidence`, or only those it lists in `artifacts`.
`maxSamples` is 1 or 3. The app's form can make and edit all of this too.

A screenshot is a PNG, JPEG or WebP file in the workspace that the work leaves there: at most 4 for
each rubric, 3 MB each, 6 MB together and 8,000 pixels a side. It goes to the reviewer model, so it
must show no secrets. A large one, such as over 2,000 pixels a side, reaches it smaller, so keep the
text in it readable. A comparison reads the ones Git keeps, so don't ignore them. A missing
screenshot counts as not judged, and the agent is told its path. One that is damaged or too large,
or that the reviewer didn't see, pauses the loop for a person. A screenshot can be old or staged, so
check what matters with a command as well.

```json
{
  "rubric": {
    "version": 1,
    "id": "brief",
    "revision": 1,
    "criteria": [
      {
        "id": "sources",
        "name": "Every claim names a source",
        "role": "mandatory",
        "anchors": [
          { "score": 0, "observable": "A claim has no source" },
          { "score": 1, "observable": "Every claim has a source" }
        ],
        "passAt": 1,
        "evidence": ["text"],
        "artifacts": ["brief"]
      }
    ],
    "minimumScored": 0
  },
  "artifacts": [{ "id": "brief", "kind": "text", "path": "brief.md" }],
  "maxSamples": 1,
  "pairwise": false
}
```

When the reviewer's samples still disagree, or it can't show evidence for its answer, the loop pauses
with `measurement-unavailable` and asks a person to look instead of going on until a cap.

#### Compare results on several numbers

Use trade-offs when a better number can cost something else, such as speed for quality. The goal's
own metric still decides progress and `--target`.

```json
{
  "metrics": [
    {
      "id": "time",
      "label": "Duration",
      "command": "node bench.mjs --time",
      "timeoutSeconds": 300,
      "unit": "s",
      "direction": "decrease",
      "minimumChange": 2,
      "limit": 60
    }
  ],
  "order": ["metric", "time"]
}
```

- `direction` is `increase` or `decrease`. A difference below `minimumChange` is a tie.
- `limit` is optional: the worst value a result may have. A result that misses it can't be chosen and
  never reaches the target.
- `order` is optional: metric ids, most important first, where `metric` is the goal's own. With it the
  loop picks a preferred result. Without it the loop asks a person. It never picks between results
  whose values overlap or weren't measured.
- `field` and `confirmReadings` work as they do for the goal's metric. Each command runs twice after
  every iteration unless `confirmReadings` is 1.
- The loop keeps every result that does best on some mix of the numbers. In a folder workspace name
  the files to save with `--keep-output`, and don't use `--protected-path`.
- Trade-offs compare whole results, so on a queue the goal is about the whole loop, not each item.
- Results are compared only when they were measured the same way on the same kind of machine. A
  changed compiler or dependency, or a busy machine, is not detected.
- `edit --no-tradeoffs` removes them. A new `limit` or `order` applies to the results so far.

`QUIRKY loop draft --agent <agent> --prompt <text>` suggests a goal with one short model call. It
starts nothing and runs no suggested command. Read the commands before you use them.

A host that is too old for a goal or an allowance refuses it with `incompatible_runtime` and names
the flags to leave out. No loop is created without the settings you asked for.

### Choose what a new session inherits

`--session` decides only whether the agent's session is kept. `--handoff <policy>` replaces it, so
passing both is an error, and also decides what a new session is told. Every policy passes the task,
protected paths, steering notes, remaining limits and any `--handoff-file`; no policy passes earlier
transcripts.

| Policy          | A new session also gets                                            |
| --------------- | ------------------------------------------------------------------ |
| `continue`      | nothing new: the same session goes on, or `handoff` if it was lost |
| `handoff`       | the last verified failure and the notes file                       |
| `evidence-only` | the last verified failure, without notes                           |
| `clean`         | neither                                                            |
| `adaptive`      | chosen for each iteration from the loop's progress                 |

A `--handoff-file` that is not text is left out, because its content can't be checked.
In `loop edit` it replaces the list; a file already on it keeps its approved digest.
The new session works in the same folder, so it can still read files that earlier ones left there.
`edit --handoff-checkpoint <n>` names a verified result that must stay current, and `edit
--no-handoff` returns the loop to `--session`. `paused: handoff` means a replacement could not start
safely; the detail says why. Nothing was sent, so it costs none of the loop's cost or iterations.
A new session never renews a limit or an allowance.

### Ask whether the approach still pays off

`--referee advise`, on `create` with a goal or on `edit`, records after each iteration whether to keep
going, start over, go back or ask, with the iterations it is based on. The rail shows it on the
iteration. Nothing else changes. `--referee act` also lets the loop follow it:
wait, pause as `no-progress`, start a new session (with `--handoff adaptive`), or restore a checkpoint
(with automatic recovery). Limits, stops and `--no-progress` always come first, and advice never
completes a loop. `--max-resets` limits how many new sessions advice and `--exploration` may start
together; those that `--session` or another handoff policy starts don't count. Once they are used up,
a stall pauses the loop as `no-progress` instead. `edit --no-referee` turns it off, and so does `--standard`.
`advise` can also suggest another approach, from what the agent said it tried and which files it
changed. `act` then takes the next step that `--exploration` or `onStall` of the race settings allows:
a new session, a different approach, another agent or a race. It never allows a step by itself: without
those settings it pauses. Advice that needs a model call is paid from the loop's budget.
With `--tradeoffs-file`, a result that trades one number for another counts as neither a gain nor a
stall, and advice never goes back over a result a person chose.

### Ask before a fresh session

With `--ask-before-reset` the loop pauses and asks before it ends the working session because progress
stalled or because of advice. It needs a goal. `--handoff adaptive` then keeps a stuck session until a
person agrees; an attempt that crashed and the next queue item still get a new one. Only
`--exploration` or advice that the loop follows (`--referee act`) brings the question up: without them
nothing asks, and the session is kept. The question lists what is lost; files, checks, limits
and checkpoints stay. Answer it with `decide`. After `--approve` the next `resume` starts the new
session once. After `--decline` the loop goes on with the next step its settings allow, and doesn't ask
again until a result improves. If nothing gets better in the next three iterations and no step is left,
it pauses as `no-progress`. An edit that changes the goal or these settings withdraws an answer that
wasn't used yet. New sessions that `--session` or `--handoff` starts for every iteration
aren't asked about. `edit --no-ask-before-reset` turns it off, and so does `--standard`.

### More than one agent

By default one agent works on a goal with one approach at a time. Both settings below
need `--objective`. They share the loop's limits, checks and history, and never raise a limit.

#### Other approaches, other agents and a critic

`--exploration <level>` says what the loop does when progress stalls:

| Level                  | What happens                                                                           | What stays the same                      |
| ---------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| `keep-going` (default) | It pauses when `--no-progress` is on                                                   | Everything                               |
| `new-approach`         | A new session, then a request for a different approach. It pauses if neither helps     | The agent, model, permissions and files  |
| `other-agents`         | The same two steps, then the next agent in `pool` takes over. Only one works at a time | It never picks an agent you did not list |

`new-approach` and `other-agents` need `--no-progress`. `--agents-file <path>` takes the whole plan as
JSON, and `--exploration` replaces its level:

```json
{
  "version": 1,
  "exploration": "other-agents",
  "pool": [
    { "id": "codex", "agent": "codex" },
    { "id": "opus", "agent": "claude", "model": "opus", "effort": "high" }
  ],
  "maxChanges": 4,
  "critic": {
    "agent": "claude",
    "model": "opus",
    "artifacts": [
      { "id": "diff", "kind": "diff" },
      { "id": "tests", "kind": "test-report" }
    ],
    "maxRounds": 3
  }
}
```

- `pool` lists at most five other agents, in the order they are used. Leave out `model` for the
  agent's default; `effort` needs a `model`. An agent with more permissions than the loop's own agent
  can't take over. `main` is the id of the loop's own agent, so no other agent can have it.
- `rotateEvery` is a fixed rotation in iterations. It goes with `keep-going` and needs a `pool`.
- `maxChanges` counts every new session, new approach and change of agent over the whole loop.
  Resuming adds none. `--exploration` without a file starts with 4.
- `critic` reviews finished work after the loop's checks pass. It can send work back, but never
  approves anything. It needs a `complete` goal, or an `improve` goal with `--target`. Only `claude`
  can be a critic. `artifacts` are what it reads, as in a rubric; a folder workspace has no `diff`.
  The loop pauses after `maxRounds` reviews with objections.

```text
QUIRKY loop agents <loopId> [--json]
QUIRKY loop dismiss-finding <loopId> <findingId> --reason <text> [--json]
```

`agents` shows who works now and what comes next, why each other agent can or can't take over, every
change with its reason and result, and the critic's findings. A model is the one that was asked for,
not proof of the one that ran. `dismiss-finding` closes a finding that is not a defect.

#### Race several approaches

A race lets 2 to 4 agents work on the goal at once, each in its own copy of the workspace. Quirky
checks every result itself and applies one at most. `--race <path>` only sets it up:

```json
{
  "version": 1,
  "approaches": [
    { "agent": "claude", "model": null, "effort": null, "hint": "Change the algorithm" },
    { "agent": "codex", "model": null, "effort": null, "hint": "Cache the slow part" }
  ],
  "waves": 1,
  "workerMinutes": 20,
  "workerCostUsd": 2,
  "wallMinutes": 60,
  "onStall": false,
  "maxRaces": 1,
  "filesOnly": true
}
```

- `approaches` has one entry per worker. `null` leaves a model or effort at its default, or gives no
  hint. `effort` needs a `model`.
- `waves` splits the workers evenly. With 1 they all start from the current files. With more, each
  wave starts from the best checked result so far.
- `workerMinutes` and `workerCostUsd` are held for every worker before any starts. `workerCostUsd`
  may be `null` only when the loop has no `--max-cost`. An agent can go over its cost before Quirky
  sees it. `wallMinutes` is for the whole race and must leave time for the checks.
- `onStall: true` starts a race by itself when measurements show that progress stalled, at most
  `maxRaces` times. It needs `--no-progress`.
- `filesOnly: true` is a person's word that the work only changes files. A copy can't undo a
  deployment, a message or a change to a shared service. Ask them; don't assume it.
- A race needs a `complete` or `improve` goal without an evaluator or a rubric, and the root of a Git
  repository without other repositories inside it. It doesn't work in a folder workspace.
- Folders that `quirky.yaml` shares between worktrees are copied for each worker instead, so no worker
  changes another's.

```text
QUIRKY loop race <loopId> [--compare <raceId> --waves <n>] [--json]
QUIRKY loop races <loopId> [--limit <n>] [--json]
QUIRKY loop race-answer <loopId> <raceId> --apply <checkpoint> --token <token> (--path <file>... | --owned) [--json]
QUIRKY loop race-answer <loopId> <raceId> (--keep | --stop | --check-saved) [--json]
```

- `race` asks for one. A running loop starts it after the current iteration; a paused loop resumes for
  it. `--compare` repeats an earlier race with another number of waves, to see which way of working did
  better. It costs as much as the first and applies nothing.
- `races` lists what each worker did, measured and cost, newest first, and the commands an open race
  takes an answer with. A cost nobody measured is unknown, not free. The last race, and the one
  it was compared with, keep every different result, also one that couldn't be applied;
  `restore <loopId> <checkpoint> --export` copies it out.
- `race-answer` settles a race that waits for a person. `restore <loopId> <checkpoint>` shows what a
  result would change and prints the token for `--apply`. It exits with code 1 when nothing was
  applied. `--keep` leaves the files as they are, `--stop` stops the race, and `--check-saved`
  finishes a race that broke off or ran out of time, without starting a worker. A race taken back
  before it began leaves a loop that was paused for it paused.

#### If you work for the loop

A loop's own agents can't change any of this: not the agent that works now, not one it replaced, and
not a worker of a race. The host refuses `edit`, `dismiss-finding`, `race` and `race-answer` from their
terminals. `agents` and `races` only read, so you may use them. When another agent, a dismissed
finding or a race would help, print `LOOP_DECIDE: <question>` and let a person decide. Fix the critic's
findings instead of arguing with them.

### Set limits

No `--max-*` flag means no cap on that measure, so set at least one for unattended runs.
`--max-iterations`, `--max-minutes` (running time only, not time paused or waiting on you), and
`--max-cost` are checked between iterations and never interrupt one in flight. `--no-progress`
pauses after 3 consecutive iterations with no git change and identical check output.
`--protected-path` pauses a loop whose iteration touches a matching path. `--checkpoint-commits` commits
after each iteration. `--ask-before-next` pauses after every iteration until you resume.
`--resume-at-reset` resumes automatically when a usage limit resets.

The budget of a loop with a goal counts its own sessions, checks and model calls, and the agents that
its agents start through Quirky, such as pipeline stages, Pi-Bolt chats and workers. A chat counts with
the specialists and `quirky consult` peers that work for it. Once the loop has ended, is paused or has
used up its `--max-cost`, no such agent starts. `stop --now` stops them too. A chat that a person starts
fresh from one of these chats is never refused, and the loop pays for it until the loop has ended. With
`--max-cost`, the loop waits for them before its next iteration. It doesn't count Codex or Pi subagents,
or programs an agent starts itself, and `--max-minutes` covers the loop's own turns only.

### Show the worker what it changed

`--flow-queries` adds a few cited lines from the Code Intelligence plugin to each prompt: what the
source says changed since the loop started, or since you first turned this on. In a folder workspace it
compares the two indexes someone saved. It is evidence for the worker only: no done signal, cap or
pause uses it, and the evaluator isn't given it. It never builds an index. When the plugin, its access to the project or an up-to-date
index is missing, the prompt says so and the loop runs as usual. Turn it off with
`QUIRKY loop edit <loopId> --flow-queries=false`. It needs a runtime that advertises
`loops.flow-queries.v1`.

### Examples

```text
QUIRKY loop create --agent claude --prompt "Fix the failing tests" --check "pnpm test" --max-iterations 10
QUIRKY loop create --agent codex --preset interval --every 10 --prompt "Check the PR and fix CI" --check "gh pr checks" --max-minutes 480
QUIRKY loop create --agent claude --preset queue --queue-item "Add the endpoint" --queue-item "Write its tests"
```

## Observe

```text
QUIRKY loop list [--worktree <selector>] [--json]
QUIRKY loop show <loopId> [--json]
QUIRKY loop iterations <loopId> [--limit <n>] [--json]
QUIRKY loop budget <loopId> [--json]
QUIRKY loop attempts <loopId> [--limit <n>] [--json]
```

- `list` shows every loop, or one worktree's loops with `--worktree`: id, name, preset, agent,
  status, and iterations against the iteration cap.
- `show` adds the pause reason and detail, the current iteration phase, the next scheduled
  iteration, the agent's `LOOP_BLOCKED: <reason>` or `LOOP_DECIDE: <question>` message, warnings, and the latest iterations.
- For an Adaptive loop, `show` also prints the goal, its readings, what each signal said, what the
  loop does next, why it waits, and any decision a person must make. `iterations` prints the evidence behind each
  iteration, `budget` what was spent and what is held, and `attempts` what was tried. When the loop
  can use more than one agent, `iterations` and `attempts` name who did the work.
- `Why it paused` and `Needs attention` are the reasons the loop panel shows, followed by the
  commands that work now. At a limit that is used up, that is the command that raises it. With `--json`, `recovery.items` holds the same reasons with their ids,
  versions and `uncertainty`, and `recovery.revision` is what `--revision` takes. `unknown` and
  `not-tracked` never mean zero. An older host sends no `recovery`, and `show` says so.

Read the result, not the state: only `Verified complete` means the goal is proven. `Best effort`
means the loop ended without proof. `No reading` and `unknown` are never a pass or a zero.

Loop status is one of `running`, `needs-you`, `paused: <reason>`, `completed`, `stopped`. Only a
passing done signal produces `completed`; every other non-user stop is a resumable pause.
`needs-you` means the agent is blocked on a permission or prompt that a person must answer in its
tab; the loop never answers for the agent and never types over a person. An `unverifiable`
pause means the host connection dropped; that is not evidence the agent exited.

## Adjust

```text
QUIRKY loop pause <loopId> [--json]
QUIRKY loop resume <loopId> [--add-iterations <n>] [--revision <n>] [--json]
QUIRKY loop stop <loopId> [--now] [--revision <n>] [--json]
QUIRKY loop steer <loopId> <text> [--json]
QUIRKY loop edit <loopId> [setting flags] [--json]
QUIRKY loop decide <loopId> --decision <decisionId> (--approve | --decline) [--json]
QUIRKY loop accept-usage <loopId> --operation <operationId> [--assume-cost <usd>] [--assume-minutes <n>] [--json]
```

- `pause` holds the loop after the current iteration finishes.
- `resume` continues a paused loop. For a loop paused at its iteration cap, `--add-iterations N`
  raises the cap by N. Read the pause reason with `show` first: resuming without changing what
  caused it can pause the loop again. If the loop changes while you resume it, the command fails with
  `loop_changed` and resumes nothing: look at it again before you retry.
- `--revision <n>` on `resume` and `stop` names the state you read with `show`. A loop that changed
  since then fails with `loop_changed` and stays as it is. Read it again instead of retrying.
- `stop` ends the loop after the current iteration. `--now` aborts the iteration in flight. A
  stopped loop cannot be resumed, so prefer `pause` when you may continue.
- `steer` adds a note to the next iteration's prompt. It is delivered once.
- `edit` takes the same setting flags as `create` (not `--worktree`, `--agent`, `--preset`, or
  `--queue-item`) and changes only the settings you pass. Changes apply from the next iteration.
  Quote values containing spaces.
- `edit` can also remove optional settings: `--no-check`, `--no-evaluator`,
  `--no-max-iterations`, `--no-max-minutes`, `--no-max-cost`, and `--no-protected-paths`. A
  removed cap means no limit on that measure. Combining one with its setting flag (for example
  `--no-check` with `--check`) is a usage error.
- On an Adaptive loop, goal flags change only what they name. `--constraint` replaces the
  command constraints. Constraints with bounds stay: change those with `--objective-file`, or remove
  every constraint with `--no-constraints`. `--no-target`, `--no-rubric`, `--no-tradeoffs`,
  `--no-ask-before-reset`, `--recovery off`, `--no-agents`, `--no-race` and `--no-budget` remove one
  setting. `--standard` removes the goal, its
  allowance, its checkpoint policy, its `--referee` setting, its agents and its races, but keeps
  `--handoff`, the `--max-*` limits and the checkpoints already taken.
- `edit --exploration <level>` changes only the level. A level that uses no other agents also drops
  them from the plan, unless a fixed rotation uses them.
- `decide` answers a change the loop is asking about. `show` prints the command only when the host
  accepts it. Declining changes nothing and leaves the loop paused. Approving is for a person: it
  asks for confirmation at a terminal, and the loop's own terminal cannot do it.
- `accept-usage` says what unmeasured usage came to, so a loop paused with `usage-unmeasured` can go
  on. `show` and `budget` list the operation ids. A loop with a cost cap needs `--assume-cost`, and
  one with a time cap needs `--assume-minutes`. The amount is for a person to give, never a guess.

## Go back to an earlier result

A loop with a checkpoint policy keeps the baseline, the best verified result and the latest state.
`--recovery` turns it on, on `create` with a goal or on `edit`, and so does `--tradeoffs-file`.

- `--recovery ask` pauses and asks before it goes back to the best result. `automatic` goes back by
  itself. `off` keeps no more checkpoints; the ones it has stay restorable. Trade-offs need them.
- `--recovery-after <n>` is how many worse iterations in a row are allowed first: 0 to 100, 3 when you
  turn recovery on without it.
- In a folder workspace only the files that `--keep-output` names can come back.

```text
QUIRKY loop checkpoints <loopId> [--json]
QUIRKY loop choose <loopId> (<checkpoint> | --clear) [--json]
QUIRKY loop restore <loopId> <checkpoint> [--export] [--json]
QUIRKY loop restore <loopId> <checkpoint> --apply <token> (--path <file>... | --owned) [--include-not-owned] [--json]
QUIRKY loop keep <loopId> [--json]
QUIRKY loop effect <loopId> <description> [--json]
```

- `checkpoints` lists each result with what it measured and whether its files can be restored.
  With trade-offs it also says which results do best on some mix of the numbers, why the others are
  out, and which one is preferred.
- `choose` records the result a person prefers and keeps its files until they choose another or
  `--clear` it. It changes no file; use `restore` for that. Don't choose for them: report the options.
- After a loop ends, files of results nobody chose are kept for 30 days.
- `restore` alone is a preview: it changes nothing and prints a token. `--export` copies the result
  into a new folder instead. `--apply` writes the named files; `--owned` names every file only the
  loop changed. The loop must be paused or ended.
- A restore is refused, with exit code 1, when a file changed after the preview, another agent is at
  work or an editor holds unsaved text. Preview again rather than retrying.
- Use `--include-not-owned` only when the person asked to overwrite those files.
- `loop show` reports `paused: checkpoint-recovery` when results kept getting worse. When it also
  lists a restore to decide, `decide` answers it: `--approve` restores the listed files and leaves
  the loop paused, `--decline` keeps the current ones. `keep` declines it too, and `restore --apply`
  withdraws it. Without a listed restore, `keep` accepts the current files, and `resume` does the
  same and continues.
- `effect` records something a restore cannot undo, such as a deployment.
- The own terminal of a loop with a goal cannot use `restore --apply`, `choose` or `keep`. It cannot
  use `resume` or `effect` while the loop waits for a person, or `resume` when Quirky can't confirm
  what came of the last prompt.

## Things to avoid

- Do not poll `show` in a tight loop; iterations take minutes. Check at the pacing of the loop.
- Do not use a loop for work that has no machine-checkable or evaluator-checkable end; use an
  interval loop with a time or cost cap instead.
- Do not approve a decision, choose a preferred result, accept unmeasured usage, keep a worse result,
  dismiss a finding, start or answer a race, change the loop's agents, or raise a limit for a loop you
  are running in, or ask another agent to.
- Several loops in one worktree can edit the same tree; start a second one only deliberately.
