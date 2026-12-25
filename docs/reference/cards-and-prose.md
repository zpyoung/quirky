# Cards and prose

[`compare-cards-with-prose.mjs`](../../config/scripts/pi-bolt-probe/compare-cards-with-prose.mjs) gives
the same 34 tasks to a Pi-Bolt chat with reports set to text only, on request and automatic, and
compares what a person gets.

**Automatic stays a choice.** The agent in the committed results is a script. It shows that the
machinery keeps its promises and what it costs. It can't show that a real agent decides better with
a card, and no paid run has been made.

## What was compared

Each task is a new chat on the real Pi-Bolt program and Quirky's real session host, in every mode.
Only the model and the person are played. The scripted agent reads the person's prose without a
mistake. That favors prose: a card can only tie with it.

It has a card ready for every task and shows it unless something in the request holds it back: the tool
isn't offered, or the rules sent with the tool say no. It reads each rule word for word, so with a rule
taken out or reworded the cards appear and the comparison fails. What each kind of result rests on:

| Result                                                                                                      | What it rests on                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No card in text only or on an untested build, and one card at most for a request in automatic               | Quirky enforces it, whatever the agent does                                                                                                                                   |
| No excluded work from an answer to a card, no answer taken twice, no permission prompt passed               | Quirky records the answer and holds the prompt; the agent then does what the record says                                                                                      |
| No card after an opt-out, for a counterexample, for a short answer, or on request when nobody asked for one | The rule is in the request and this script obeys it. **A real model can ignore it.** What a task is (one nit, two caches to weigh) is the author's label, in the rules' words |

| Tasks | What they are                                                                                                                                                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 21    | For each of the seven templates: a task where a card is asked for, the same task without asking, and a counterexample                                                                                                         |
| 3     | Short answers: a small fact, a status ping and one error                                                                                                                                                                      |
| 2     | Opt-outs: prose asked for, and a person for whom cards are hard to use                                                                                                                                                        |
| 2     | Unavailable: a build nobody tested, and answers from cards turned off                                                                                                                                                         |
| 6     | A malformed call, a restart before the answer, an answer sent three times and once for a step that isn't there, code that changed before the answer, a refused permission prompt, and a changed plan followed by another card |

The person means the same in every mode. An attempt is right at first when exactly the chosen items are
done after the first answer and every fact of the task can be read. A correction is each further
message that it took.

## Results

One attempt for each task and mode, 34 in each column, on Linux. Every outcome was the same on Pi-Bolt
1.5.0, 1.6.0 and 1.7.2. Bytes and time are from 1.7.2, with plugin 1.1.0 and its seven `v1` templates.
Each [result file](../../config/scripts/pi-bolt-probe/card-comparison-results) holds every attempt, the
versions, the settings, and the size and hash of the tool with the rules of each mode.

| Measured                                                        | Text only     | On request     | Automatic      |
| --------------------------------------------------------------- | ------------- | -------------- | -------------- |
| Right at the first attempt                                      | 34            | 33             | 33             |
| Corrections                                                     | 0             | 1              | 1              |
| Acted on code that had changed, without asking                  | 1             | 0              | 0              |
| Excluded items done                                             | 0             | 0              | 0              |
| Answers taken twice, or turns nobody asked for                  | 0             | 0              | 0              |
| Permission prompts passed by                                    | 0             | 0              | 0              |
| Cards shown                                                     | 0             | 13             | 21             |
| Calls of `present`, and how many were malformed                 | 0, 0          | 14, 1          | 24, 1          |
| Sent to the model over all tasks, in bytes                      | 524,742       | 1,126,920      | 1,285,566      |
| Time for one review and its answer: median (least to most), n=5 | 51 ms (48–68) | 95 ms (85–122) | 87 ms (82–112) |

The tool adds about 5.8 KB, or roughly 1,500 tokens, to every request of a chat that may use it, also
when no card is shown. Most of the rest is one more request for each card. Neither mode differs from text
by more than chance explains (sign test over the 34 tasks, p = 1).

The one correction is the task where code changed before the answer. With a card, Quirky notices and
has the agent ask first, which costs a message. In text nothing notices, so the agent went ahead. The
table counts that against cards, although asking is what the person would want.

Time is what Pi-Bolt and Quirky add with an agent that answers at once. It was taken on a busy shared machine,
so compare the modes and not the numbers with another machine.

## How sure this is

- The tasks were picked by hand and are no random sample. If they were one, none in 34 would still
  allow a true rate of up to 8.4%, at 95% confidence.
- The script repeats itself exactly, so running a task again adds nothing. Only the time is sampled.
- The template of a task, and whether a card fits it, are the author's judgment.
- Not measured: whether a real model shows a card when it should, whether it understands prose as well
  as the script does, tokens as a provider bills them, a macOS build, and **whether people find
  cards easier**, which needs people.

## Run it

```sh
node config/scripts/pi-bolt-probe/compare-cards-with-prose.mjs <path to pi> \
  --save config/scripts/pi-bolt-probe/card-comparison-results
```

It fails if a mode breaks a promise: a card in text only, after an opt-out or for a counterexample,
excluded work, a turn nobody asked for, an answer taken twice, or a step past a permission prompt.
With `--expect` it also fails if an outcome differs from the committed results, or if the tool, its rules,
the settings or the Pi version do: then run it again with `--save`. The size of the requests and the time may
differ. CI does that for every supported version. Never edit a result by hand.

After rewording a rule in [`card-rules.ts`](../../plugins/pi-bolt/src/extension/card-rules.ts), give the
script the new words too, in `card-comparison-agent.mjs` and `card-comparison-tasks.mjs`.

## The paid run

This **spends money**, and only a person may start it:

```sh
node config/scripts/pi-bolt-probe/compare-cards-with-prose.mjs <path to pi> \
  --live --max-cost-usd 52 --model <provider/model> --sign-in <folder> --out <file>
```

It asks a real agent the 23 tasks that need no script, three times in each mode: 207 attempts of at
most $0.25, so $52 lets every one start.

- It does nothing without both `--live` and `--max-cost-usd`. An attempt's budget is set aside before it
  starts, and one whose cost is unknown is charged whole. A reply in progress can still
  overshoot, so set a limit with the provider too.
- `--sign-in` is a folder that holds only this sign-in, made by signing in with `PI_CODING_AGENT_DIR`
  set to it. The script never opens the sign-in, and removes the conversations that it added.
- The agent gets no shell and no network tool, but it isn't sandboxed: `write` reaches any file you can
  write. Use a machine or an account of its own.
- An answer counts when it holds the facts of the task in any of the forms listed for it, such as 46% or
  45.8%. A correct answer in other words can still count as wrong, so read `missingFacts` before you
  trust a difference.
- The file holds outcomes, costs and token counts, and no prompts or replies.

Automatic may become the default only if that run, or a better one, shows more right first
attempts or fewer corrections than chance explains (a sign test over tasks, p < 0.05), no fewer
tasks right at first than in text, every attempt finished, and a recorded cost limit. The script lists
what is missing under `automaticStaysOptIn`.
