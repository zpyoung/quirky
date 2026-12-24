# Pi Durable: decision

Whether Quirky should offer an agent built on `@earendil-works/pi-durable`, and through which path.

**Recommendation: revise.** Don't connect it through ACP, and don't rely on the library's own safety
alone. Continue only with a narrow structured-session adapter and the five host guards below. The
library's storage and recovery held up. What failed is what it leaves to its host, and what Quirky's ACP
path can't carry.

Every claim carries one of these labels:

- **Observed**: the [prototype](../../config/scripts/pi-durable-prototype) ran it. Results from the last
  local run are in [results/1.11.0](../../config/scripts/pi-durable-prototype/results/1.11.0/summary.md).
- **Read**: traced in the library's or Quirky's source. Nothing ran it.

The local runs used Linux x64, Node 22.24.0, a stand-in model and deterministic tools. The
[workflow](../../.github/workflows/pi-durable-prototype.yml) repeats them on Linux and macOS, on Node and on
the app's Electron runtime. Until it passes, macOS and Electron are untested.

## What the library does when its process is killed

A supervisor kills a real worker with SIGKILL, reopens the same database and reads what tools did from
files outside the worker. **Observed**:

| Killed during               | Library alone                                                                                        | With host guards                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Handing over a message      | Saved whole or absent. Asking again with the same id gives one message                               | Same                                                                         |
| Model streaming             | The request is made again. After four killed attempts the run ends, visibly `interrupted`            | Same                                                                         |
| A safe read                 | Runs again                                                                                           | Same                                                                         |
| An edit, before its receipt | Not run again by the library, and reported `interrupted`. **If the model asks again, it runs twice** | Held as `unknown`, and further edits are refused until the outcome is proven |
| A parked CI wait            | Still parked. One build, although the trigger was sent twice with one key                            | Same                                                                         |
| A pending approval          | Still pending. Nothing ran before the answer                                                         | Same                                                                         |
| A child's edit              | As for an edit, **including the duplicate**                                                          | Held as `unknown`                                                            |
| Stop, before it was saved   | **The stopped work continues** and made an edit after the Stop                                       | The saved Stop is applied before anything resumes                            |
| Stop, after it was saved    | Stays stopped                                                                                        | Same                                                                         |

Three problems need no crash at all. **Observed**:

- **One id used for two different messages** returns the first message and drops the second silently.
- **A second process can open the same database.** Both then write, and an edit ran twice. The first owner
  only fails at its next write.
- **Stop during an edit** reports `aborted`, even when the edit already happened.

| Violations              | Library alone, 28 runs | With guards, 62 runs | Same random kills, no guards, 24 runs |
| ----------------------- | ---------------------- | -------------------- | ------------------------------------- |
| Silent input loss       | 1                      | 0                    | 0                                     |
| Duplicate edits         | 3                      | 0                    | 12                                    |
| Unauthorized edits      | 1                      | 0                    | 0                                     |
| Simultaneous writers    | 2                      | 0                    | 0                                     |
| Uncertain, not reported | 1                      | 0                    | 0                                     |

The guarded runs include 24 rounds killed one to four times at arbitrary moments. The last column repeats
those rounds without the guards, to show that they can catch a fault. Its count changes from run to run.
The suite fails on any guarded violation, and on any library result that differs from the first column.

### The five guards

1. **One owner.** An operating-system lock held for the life of the process. It refused every second opener,
   including while the first was stopped but alive, and was free after SIGKILL.
2. **An input digest**, saved in the same commit as the message. The same id with other text is refused.
3. **An edit intent**, saved before the effect and closed after it. An open intent with no receipt is `unknown`.
4. **A gate** that refuses every edit while one is `unknown`. A receipt lookup lifts it by proving that the
   edit happened or didn't.
5. **A saved Stop**, applied after opening and before resuming.

## ACP compared with a narrow adapter

The ACP column is Quirky's real ACP adapter, process owner and chat journal, driving a bridge as they
would drive an agent a plugin declares. The narrow adapter speaks to the worker directly and settles
unconfirmed messages with Quirky's own `reconcileSubmissions`. **Observed**:

| Capability                           | Library                       | ACP today       | ACP plus private requests | Narrow adapter |
| ------------------------------------ | ----------------------------- | --------------- | ------------------------- | -------------- |
| Stable request identity              | Yes, without a digest         | **Unsupported** | Supported                 | Supported      |
| Load after a crash                   | Yes                           | Partial         | Partial                   | Supported      |
| Steering that keeps the running work | Yes                           | **Unsupported** | Supported                 | Supported      |
| Cancellation                         | Yes, once saved               | Partial         | Partial, same request     | Supported      |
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
- **Cancellation.** It works, and ends the agent process.
- **Approval.** The reopened agent asked again. With no prompt running, Quirky answered `cancelled` and
  showed no card. The edit stayed parked with nobody asked.
- **Telemetry.** Tool rows appear, for the child too. Nothing marks the child as a child, or work as parked.

Private requests fix the protocol but not the chat. Quirky's generic ACP dialect calls none of them, so they
need new Quirky code as well, with two sources of truth for every turn. That is the narrow adapter's work
without its clarity.

The narrow adapter here covers only the verbs in the table. It is not the whole
[`StructuredAgentSessionAdapter`](../../src/main/native-chat/agent-session-wire/structured-agent-session-adapter.ts)
contract: options, rewind, compaction, relay, attachments and usage are missing.

## Measurements

Linux x64, 4 CPUs, Node 22.24.0. **Observed**:

| Measured                           | Samples | Median | p95    |
| ---------------------------------- | ------- | ------ | ------ |
| Node alone                         | 20      | 25 ms  | 28 ms  |
| Cold start from installed packages | 20      | 134 ms | 145 ms |
| Cold start from one bundled file   | 20      | 80 ms  | 90 ms  |
| Reopen and resume one parked turn  | 20      | 152 ms | 193 ms |
| Reopen and resume after 200 turns  | 20      | 155 ms | 180 ms |
| CPU to start and resume            | 5       | 176 ms | 213 ms |
| CPU while parked, per second       | 5       | 3 ms   | 6 ms   |
| Memory while parked                | 5       | 66 MB  | 67 MB  |

Model requests for one message, counted by the stand-in. **Observed**, one run per profile each:

| Case                                       | Requests | Without the crash |
| ------------------------------------------ | -------- | ----------------- |
| Killed while the model answers             | 2        | 1                 |
| Killed on all four attempts                | 4        | 1                 |
| Killed during a read, an edit or a CI wait | 2        | 2                 |

A real provider would bill the repeated request. The library's default wait before a retry is 2 seconds
(**Read**). The prototype uses 20 ms, so real recovery from a cut-off model request takes longer.

## Packaging constraints

- **Size.** 92 packages, 13,868 files and 105 MB installed. As one file, the worker is 0.4 MB, or 3.1 MB with
  every provider client. Ship a bundle. The worker started from its bundle; the provider bundle was only
  built, never run. **Observed**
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
- Parked work costs almost nothing and resumes in well under a second.
- Unsafe tools are never rerun by the library itself.
- Pi-Bolt is untouched. The prototype shares no code, state or fixture with it.

What must be true first:

1. **This workflow passes on macOS and on Electron.** Nothing here proves either.
2. **A new driver exists beside `pi-rpc` and `acp`** in
   [plugin-agent-manifest.ts](../../src/shared/plugins/plugin-agent-manifest.ts), negotiated by capability. An
   older host has to refuse it with a reason, not fall back to ACP.
3. **All five guards ship in the worker**, with this suite running against the shipped worker, not the prototype.
4. **Every tool that can change something records an intent.** The prototype guards one tool. A shell command
   needs it too, and has no receipt to look up, so it stays `unknown` until a person decides.
5. **A person can settle an `unknown`.** The prototype can only prove one from a receipt. Without that action, an
   unproven edit blocks every later edit.
6. **The host holds sends and Stops until the worker confirms them**, as the prototype's supervisor does. Quirky's
   journal already does this for sends.
7. **Each execution host keeps the database beside its session**, on a local disk, for SSH and plain folder
   workspaces too. Quirky's journal stays what desktop, mobile and paired clients read. This is a design
   requirement. None of it was tested.

Stop instead if the guards can't be kept outside the library's internals, or if an upgrade changes a recorded
library result in a way the guards don't cover.

## Not tested

- **Power loss, host crash or disk failure.** Only the process was killed. The library uses SQLite with
  `synchronous = NORMAL`, so its newest commits can be lost when power fails (**Read**).
- **Processes a tool started.** They can outlive a killed worker and finish later. The prototype's tools run
  inside the worker, so an absent receipt was final here. With a real shell it might not be.
- **A real provider, sign-in, or a model's own judgment.** The stand-in either accepts an interruption or asks for
  the same edit again. A real model could also change the edit, which no operation id would catch. The gate
  refuses that too.
- **A network file system**, where the lock and SQLite's write-ahead log may not work.
- **Migration** of a database between library versions.

## Running it

```sh
cd config/scripts/pi-durable-prototype
npm ci --ignore-scripts
node run-recovery-cases.mjs --out /tmp/pi-durable/recovery.json
node measure-runtime.mjs --out /tmp/pi-durable/measurements.json
```

The ACP comparison runs from the repository root, after the app's packages are installed:

```sh
pnpm exec tsx --conditions=quirky-source config/scripts/pi-durable-prototype/run-bridge-comparison.mjs
```
