# Pi Durable: decision

Whether Quirky should offer an agent built on `@earendil-works/pi-durable`, and through which path.

**Recommendation: revise.** Don't connect it through ACP, and don't rely on the library's own safety
alone. Continue only with a narrow structured-session adapter and the five host guards below. The
library's storage and recovery held up. What failed is what it leaves to its host, and what Quirky's ACP
path can't carry.

**What was built.** The [Pi Durable plugin](../../plugins/pi-durable/README.md) follows this decision: a separate,
opt-in agent on its own `pi-durable` driver, with all five guards in the worker it ships. It answers with a
stand-in model until a person [approves a real one](#approved-models-and-their-credentials) on the host. [The integration choice](../readme/plugin-sdk.md#the-pi-durable-driver) is in the SDK reference. The
kill-and-reopen suite below now runs against that shipped worker.

Every claim carries one of these labels:

- **Observed**: the [prototype](../../config/scripts/pi-durable-prototype) ran it. Results from the last
  local run are in [results/1.11.0](../../config/scripts/pi-durable-prototype/results/1.11.0/summary.md).
- **Read**: traced in the library's or Quirky's source. Nothing ran it.

The local runs used Linux x64, a stand-in model and deterministic tools, on Node 22.24.0 and on the app's
Electron 45.6.1 running as Node. The [workflow](../../.github/workflows/pi-durable-prototype.yml) repeats them
on Linux and macOS. Until it passes, macOS is untested. A [second workflow](../../.github/workflows/pi-durable-bridge.yml)
repeats only the ACP comparison, on Linux, when Quirky's own chat code or this document changes.

## What the library does when its process is killed

A supervisor kills a real worker with SIGKILL, reopens the same database and reads what tools did from
files outside the worker. **Observed**:

| Killed during                            | Library alone                                                                                        | With host guards                                                             |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Handing over a message                   | Saved whole or absent. Asking again with the same id gives one message                               | Same                                                                         |
| Model streaming                          | The request is made again. After four killed attempts the run ends, visibly `interrupted`            | Same                                                                         |
| A safe read                              | Runs again                                                                                           | Same                                                                         |
| An edit, before its receipt              | Not run again by the library, and reported `interrupted`. **If the model asks again, it runs twice** | Held as `unknown`, and further edits are refused until the outcome is proven |
| A parked CI wait                         | Still parked. One build, although the trigger was sent twice with one key                            | Same                                                                         |
| A pending approval                       | Still pending. Nothing ran before the answer                                                         | Same                                                                         |
| A child's edit                           | As for an edit, **including the duplicate**                                                          | Held as `unknown`                                                            |
| Stop, before it was saved                | **The stopped work continues** and made an edit after the Stop                                       | The saved Stop is applied before anything resumes                            |
| Stop, after it was saved                 | Stays stopped                                                                                        | Same                                                                         |
| A message, then Stop, with neither saved | **The message is sent again and runs** after the Stop                                                | The message is withdrawn, visibly, and never runs                            |
| Reopening, a second time                 | A message being sent again still arrives once                                                        | Same, and a saved Stop is still applied first                                |

Three problems need no crash at all. **Observed**:

- **One id used for two different messages** returns the first message and drops the second silently.
- **A second process can open the same database.** Both then write, and an edit ran twice. The first owner
  only fails at its next write.
- **Stop during an edit** reports `aborted`, even when the edit already happened.

| Violations              | Library alone, 30 runs | With guards, 69 runs | Same random kills, no guards, 24 runs |
| ----------------------- | ---------------------- | -------------------- | ------------------------------------- |
| Silent input loss       | 1                      | 0                    | 0                                     |
| Duplicate edits         | 3                      | 0                    | 6                                     |
| Unauthorized edits      | 2                      | 0                    | 12                                    |
| Simultaneous writers    | 2                      | 0                    | 0                                     |
| Uncertain, not reported | 1                      | 0                    | 1                                     |

The guarded runs include 24 rounds killed one to four times at arbitrary moments. In this run, 11 of the 47
kills hit a worker that was still reopening after an earlier one. In 8 rounds a person also pressed Stop at an
arbitrary moment. The last column repeats those rounds without the guards, to show that they can catch a
fault. Its counts change from run to run. The Electron run gave the same first two columns.

One such round in CI found a chat that would not open again. A kill in the moment SQLite makes the session file
leaves a transaction that a read-only connection can't undo, and the check before each start only read. The worker now
undoes it first, and a case of its own repeats that moment.

The suite fails on any guarded violation, on any library result that differs from the first column, and on any
named case whose outcome differs from the
[recorded one](../../config/scripts/pi-durable-prototype/expected-outcomes.mjs): what a lost send or an uncertain
edit is reported as, how many edits, builds and model requests there were, and how the run ended. A random
round has no single right outcome, so there only the violations are checked, and that the run finished and the
message ended in a state a person can read.

An edit counts as unauthorized after a Stop if a later worker began it, or if the stopped worker began it after
confirming the Stop. One that the stopped worker had already begun is not counted: the two crossed.

### The five guards

1. **One owner.** An operating-system lock held for the life of the process. It refused every second opener,
   including while the first was stopped but alive, and was free after SIGKILL.
2. **An input digest**, saved in the same commit as the message. The same id with other text is refused.
3. **An edit intent**, saved before the effect and closed after it. An open intent with no receipt is `unknown`.
4. **A gate** that refuses every edit while one is `unknown`. A receipt lookup lifts it by proving that the
   edit happened or didn't. Without a receipt, a person says which it was.
5. **A saved Stop**, applied after opening and before resuming. It also withdraws any earlier message that turns
   out never to have arrived.

## Who owns a session, and what wakes it

The guards above protect one worker's session file. The host adds the rest. **Observed**: a
[script](../../config/scripts/pi-durable-prototype/run-ownership-cases.mjs) runs Quirky's real host code and the
shipped worker as separate processes, with a stand-in model. It kills either one with SIGKILL at twelve points: after
Quirky's journal took a message, around the worker's save of it, before a model's answer and before that answer is
saved, around an edit and its receipt, around a Stop, and around a wake. A thirteenth, before the journal takes the
message, kills only the host, because no worker has heard of it. More cases end the host in the middle of an answer,
and some use an approved model on a stand-in provider. The
[last local run](../../config/scripts/pi-durable-prototype/results/1.11.0/ownership.md) held every check.

| What happens                                                          | Result                                                                                                                                                      |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Either process dies at any of those points                            | One transcript, one worker, each edit at most once, and every message accepted or rejected by its own id. An edit cut off before its receipt is asked about |
| The host dies after its journal took a message, before a worker did   | The message shows as not delivered, comes back as a queued card, and is sent once under a new id after the next message. The chat then shows its text twice |
| Either process dies during a model request                            | The request is made once more. A kill anywhere else repeats none                                                                                            |
| The host dies or quits in the middle of an answer                     | The whole answer is shown once. It takes the place of what there was of it, also when the worker had saved more than the chat showed                        |
| The same with a model that may not work unattended                    | What there was of the answer stays, once. The chat asks for the message to be sent again                                                                    |
| A person stops an answer                                              | The turn ends with every word the worker saved, also the ones it sends after it took the Stop                                                               |
| A worker dies while two messages wait for it                          | The first is settled by its own id once the next worker can tell whether it was saved. The second goes to that worker                                       |
| A model is withdrawn while its chat waits                             | No worker starts and the work stays saved. It goes on after the model is approved again                                                                     |
| The spending record can't be read                                     | Only chats that use a model wait, and each says why once. They go on by themselves once it can be read                                                      |
| A second host sends, and has read the newest rows                     | It ends the first host's worker, even a busy one whose lease has not run out, and goes on from what that worker saved                                       |
| A second host sends, and has not                                      | Refused before anything is recorded. The first host's worker is left alone                                                                                  |
| Two hosts send at the same moment                                     | One worker at a time. A message is in the chat exactly if its host took it. Both can be refused a worker, and the chat then says so                         |
| Two hosts start together on work that is due                          | One of them takes it up, once                                                                                                                               |
| A replaced host was asleep and wakes                                  | Its late rows are refused, and it doesn't take the chat back by itself                                                                                      |
| A worker wakes after another replaced it                              | Its next commit fails inside its own transaction, also when the lock file is gone                                                                           |
| A worker still runs that no lease names                               | It is ended by the process id and start time it wrote down, and the work goes on                                                                            |
| The host's lease runs out                                             | A host that only starts leaves the running worker alone while its own host lives, and takes over once that host is dead                                     |
| The host doesn't answer                                               | The client gets no answer. Asking again with the same id sends nothing twice                                                                                |
| A newer save format or task, another profile's session, an old plugin | Refused with the reason. The session file keeps its digest                                                                                                  |
| No room on the disk                                                   | The chat says so and stops. It goes on with the next message once there is room                                                                             |
| A chat waits and nobody has it open                                   | Its worker ends. One worker starts when the wait is over, or finds a signal that came in between                                                            |

How it does that:

1. **Identity.** The host names itself, its profile, the agent, the chat and the conversation. The worker saves that in
   the session file and refuses any other.
2. **Generation.** Each worker takes the next number in the session file, and every later transaction checks it. The
   host's own fence travels with it, and a worker with an older fence than the saved one is refused.
3. **Proof of exit.** A worker writes down its process id and start time. The next start sees that process gone, or
   ends it by both, before another opens the file.
4. **Paused opening.** The versions, tasks and owner are checked read-only first. Then the saved Stop is applied, the
   host settles its messages against what the worker saved, and only then the work resumes.
5. **Schedule.** The worker saves whether it has work now, later or not at all. It says so before the commit that adds
   work, so a crash can only make it say too much. The host reads that file at startup, four chats at a time.

A task of an unknown kind and a newer schema of the library itself are refused the same way, but no case tries them. An
upgrade of that schema keeps a copy of the old file beside the new one. No such upgrade has
happened yet, so nothing has tested it.

Two hosts on one data folder don't happen in the app, which allows one per profile. The script starts them that way on
purpose. A host keeps leases in memory and saves whole records, so two that both run can overwrite each other's lease,
and the saved fence can go back. The lock and the generation in the session file are what still keep it to one writer.
In 2 of about 115 extra races, a host whose journal writes were refused kept starting workers, once or
more a second, and ended the other host's. In one of them that went on for the 35 seconds it was watched.

## ACP compared with a narrow adapter

The ACP column is Quirky's real ACP adapter, process owner and chat journal, driving a bridge as they
would drive an agent a plugin declares. The narrow adapter speaks to the worker directly and settles
unconfirmed messages with Quirky's own `reconcileSubmissions`. The last three columns are **Observed**: a script
grades them and fails when this table says something else. The Library column is a hand-written summary of the
recovery runs above, not a grade.

| Capability                           | Library                       | ACP today       | ACP plus private requests | Narrow adapter |
| ------------------------------------ | ----------------------------- | --------------- | ------------------------- | -------------- |
| Stable request identity              | Yes, without a digest         | **Unsupported** | Supported                 | Supported      |
| Load after a crash                   | Yes                           | Partial         | Partial                   | Supported      |
| Steering that keeps the running work | Yes                           | **Unsupported** | Supported                 | Supported      |
| Cancellation                         | Yes, once saved               | Partial         | Supported                 | Supported      |
| Parked approval after a crash        | Yes                           | **Unsupported** | Supported                 | Supported      |
| Task telemetry                       | Yes                           | Partial         | Supported                 | Supported      |
| Authoritative receipt lookup         | Yes, while there is one owner | **Unsupported** | Supported                 | Supported      |

What the ACP cells mean:

- **Identity and receipts.** Quirky sends a plugin's ACP agent no message id, so the saved message can't be
  found again. Quirky also records the message as `accepted` when it opens the turn. Killing the agent
  before and after it saved the message gave the same record, `accepted`, both times. The turn then shows as
  interrupted, but nothing says the message was lost.
- **Load.** The conversation reopens, but Quirky shows no running turn. When the parked CI result arrived, the
  agent finished and sent its answer, and the chat never showed it.
- **Steering.** Quirky cancels the running prompt to steer. That cancelled the CI build.
- **Cancellation.** Quirky's cancel stopped the work, and the agent was still running. The second half of Quirky's
  Stop then ended the agent process, so the next message needs a reload. The comparison replays that half in the
  host's order. That the host takes those steps for every ACP agent is **Read**. A private request can save the
  Stop and leave the agent ready for the next message.
- **Approval.** The reopened agent asked again. With no prompt running, Quirky answered `cancelled` and
  showed no card. The edit stayed parked with nobody asked.
- **Telemetry.** Tool rows appear, for the child too. Nothing marks the child as a child, or work as parked.

Private requests fix the protocol but not the chat. Quirky's generic ACP dialect calls none of them, so they
need new Quirky code as well, with two sources of truth for every turn. That is the narrow adapter's work
without its clarity.

The narrow adapter here covers only the verbs in the table. It is not the whole
[`StructuredAgentSessionAdapter`](../../src/main/native-chat/agent-session-wire/structured-agent-session-adapter.ts)
contract: options, rewind, compaction, relay, attachments and usage are missing. The one the app ships is in
[src/main/pi-durable](../../src/main/pi-durable/durable-session-adapter.ts).

## Measurements

Linux x64, 4 CPUs, Node 22.24.0 and Electron 45.6.1 running as Node 24.23.0. Medians, with the p95 in
brackets. Other programs used the machine during these runs. **Observed**:

| Measured                           | Samples | Node         | Electron     |
| ---------------------------------- | ------- | ------------ | ------------ |
| The runtime alone                  | 20      | 21 ms (25)   | 57 ms (65)   |
| Cold start from installed packages | 20      | 258 ms (321) | 317 ms (369) |
| Cold start from one bundled file   | 20      | 119 ms (128) | 177 ms (219) |
| Reopen and resume one parked turn  | 20      | 125 ms (147) | 157 ms (174) |
| Reopen and resume after 200 turns  | 20      | 278 ms (330) | 361 ms (401) |
| CPU to start and resume            | 5       | 127 ms (130) | 162 ms (166) |
| CPU while parked, per second       | 5       | 0.2 ms (0.2) | 0.1 ms (0.2) |
| Memory while parked                | 5       | 63 MB (63)   | 104 MB (104) |

The two reopening rows and the parked ones run the shipped bundle.

Model requests for one message, counted by the stand-in. **Observed**, and checked on every run:

| Case                                       | Requests | Without the crash |
| ------------------------------------------ | -------- | ----------------- |
| Killed while the model answers             | 2        | 1                 |
| Killed on all four attempts                | 4        | 1                 |
| Killed during a read, an edit or a CI wait | 2        | 2                 |

A real provider would bill the repeated request. The library's default wait before a retry is 2 seconds
(**Read**). The prototype uses 20 ms, so real recovery from a cut-off model request takes longer.

## Packaging constraints

- **Size.** 92 packages, 13,868 files and 105 MB installed. The worker the plugin ships is one
  file of 1.1 MB, with the two provider clients that approved models need. With every client it is 3.1 MB, which was
  only built, never run. **Observed**
- **Install scripts.** Only `protobufjs` has one. Everything here works with scripts disabled. **Observed**
- **Runtime.** Needs Node 22.19 or later and the built-in `node:sqlite`, which Node 22 calls experimental. It is
  ESM only. No native module to compile or sign. It runs headless.
- **Source.** The published 1.11.0 differs from the reviewed revision `a6f957f2` in 4 of 114 files:
  `env/index.ts`, `env/node.ts`, `harness/compaction.ts` and `tools/bash.ts`. Scheduling, submissions and
  storage are identical. **Observed**
- **Stability.** The library calls itself experimental and says its API changes without notice (**Read**). Pin
  the exact version, and rerun the suite before every upgrade.

## What the Pi Durable agent issue (FAB-135) may assume

- A committed message, approval, CI result or Stop survives a process crash, and a message can be looked up by
  its exact id.
- While one owner holds the lock, an id that isn't in the database was not delivered.
- Parked work uses almost no CPU and resumes in well under a second. It is not free: each parked session holds a
  worker of about 63 MB on Node, or 104 MB on Electron, until the host's idle check ends it. The host then starts it
  when it is due.
- Unsafe tools are never rerun by the library itself.
- Pi-Bolt is untouched. The worker shares no code, state or fixture with it.

What had to be true first, and where it stands:

1. **The workflow passes on macOS**, on Node and on Electron. Still open here: the local runs were on Linux, and only
   the workflow can show it.
2. **A new driver beside `pi-rpc` and `acp`**, negotiated by capability. Done: `pi-durable` needs the
   `agentHarness.durable` contract. The 2026.1224.0 release's own manifest code refused the plugin and named the
   driver, and refused the contract too when the driver was changed to `acp`. **Observed**, and checked again in the
   [plugin workflow](../../.github/workflows/plugin-kit.yml).
3. **All five guards ship in the worker**, with this suite running against it. Done. The prototype's worker is gone.
   Only the library-alone column still uses a test-only worker, which turns the guards off.
4. **Every tool that can change something records an intent.** Done for the one edit tool there is. A shell command
   has no receipt to look up, so it would stay `unknown` until a person decides.
5. **A person can settle an `unknown`.** Done. The chat shows an unproven edit as a card with both answers, and
   a message nobody confirmed can be settled the way every other agent's can.
6. **The host holds sends and Stops until the worker confirms them.** Done, through Quirky's journal for sends and a
   saved Stop beside the database.
7. **Each execution host keeps the database beside its session.** Done: one folder for each saved session, in the
   host's own state folder and never in the workspace. Tests cover a plain folder, a git worktree and a paired
   client. A real SSH host was not used.

Stop instead if the guards can't be kept outside the library's internals, or if an upgrade changes a recorded
library result in a way the guards don't cover.

## Approved models and their credentials

The host resolves the provider, model and effort, holds the key and authorizes the spending. The worker asks it
before every HTTP request and gets a loopback route and headers for one attempt. The route takes only an attempt the
host gave out and has not seen used, with the effort and kind of request it was asked for. The host does take the
worker's word for which message a request serves, so a changed worker could name a person's earlier message for work
of its own. Each of its requests would still be asked for, recorded and held to any limit.

**Why a relay, and not a key for the worker.** The worker saves its state and runs tools, so a key in its
environment, memory or database could end up in a tool's output or a copied session. A relay on the host keeps the key
out of all of them, and is also the one place that sees every request the library makes: its retries,
its compactions and its child conversations. Quirky already had one for Mercury, with a sealed key store, a price list and a
spending record, so the agent uses those. Its keys and approvals are its own: no Mercury profile's key is
used. An account sign-in that Mercury can use belongs to its own gateway, so a model that needs one is refused.

**Observed** with [stand-in providers](../../config/scripts/pi-durable-prototype/run-approved-model-cases.mjs), through
Quirky's own adapter, relay, spending record and journal, and the shipped worker:

| Case                                            | Result                                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Answered request                                | One request, one charge. Selected and served model, effort, limits and price source are recorded                       |
| The same message or receipt again, or a reopen  | No request and no charge                                                                                               |
| Revoked key                                     | One try, then its own message. A new key works in the same chat                                                        |
| Rate limit                                      | Four tries, each authorized and recorded on its own. Nothing is charged                                                |
| Cut connection                                  | Asked again, and only the whole answer is shown. The cut try stays held against the limit, because its cost is unknown |
| Unreachable provider                            | Nothing is charged. The tries stay held against the limit too                                                          |
| Subscription, model, key or price missing       | Four different messages, and no request                                                                                |
| Work no person asked for                        | Refused, unless the person allowed it and, for a model billed by use, set a limit                                      |
| Headers sent again, or changed                  | Refused, with no request and no charge. That includes a new attempt id and another effort                              |
| Effort on OpenRouter                            | Recorded and held to the approval, though it is sent in a field of its own                                             |
| Spending record busy or newer                   | An approval saves nothing without its limit. The chat still learns that its worker ended                               |
| The same request on a host with other approvals | Refused there. That host's own model answers only once it is chosen                                                    |

The keys planted for these runs were in none of the files, journals, logs or worker environments they left behind. Two
library settings matter here. Its provider clients retry on their own, so the worker turns that off and lets the
library retry. A message sent while a run fails would wait for the next one, so the worker tells the library to
go on with it.

## Not tested

- **Power loss or a kernel crash.** Only processes were killed, and a full disk was a limit on the file's size. The library uses SQLite with
  `synchronous = NORMAL`, so its newest commits can be lost when power fails (**Read**).
- **Processes a tool started.** They can outlive a killed worker and finish later. The prototype's tools run
  inside the worker, so an absent receipt was final here. With a real shell it might not be.
- **A real provider or key.** Every model request here went to a stand-in on loopback. The first real one needs a person
  who approves a model on a host. A provider's own `retry-after` is not followed: the waits are 2, 4 and 8 seconds.
- **A model's own judgment.** The stand-in either accepts an interruption or asks for
  the same edit again. A real model could also change the edit, which no operation id would catch. The gate
  refuses that too.
- **The packaged app.** Electron ran unpackaged, with `ELECTRON_RUN_AS_NODE`.
- **A network file system**, where the lock and SQLite's write-ahead log may not work.
- **Migration** of a database between library versions.

## Running it

```sh
npm ci --ignore-scripts --prefix plugins/pi-durable
node config/scripts/pi-durable-prototype/run-recovery-cases.mjs --out /tmp/pi-durable/recovery.json
node config/scripts/pi-durable-prototype/run-ownership-cases.mjs --out /tmp/pi-durable/ownership.json
node config/scripts/pi-durable-prototype/measure-runtime.mjs --out /tmp/pi-durable/measurements.json
```

The ownership cases need the app's packages too, and take about four minutes. `--only` picks some by name.

`node plugins/pi-durable/build-worker.mjs --check` proves that the shipped file is what its sources build.

The ACP comparison and the approved-model cases run from the repository root, after the app's packages are installed:

```sh
pnpm exec tsx --conditions=quirky-source config/scripts/pi-durable-prototype/run-bridge-comparison.mjs
pnpm exec tsx --conditions=quirky-source config/scripts/pi-durable-prototype/run-approved-model-cases.mjs
```
