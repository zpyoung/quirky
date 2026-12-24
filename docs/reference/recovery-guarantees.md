# Recovery guarantees

What survives when Quirky, a plugin worker or a reply is lost part way through a request, and which
component decides what happens next.

Traced at `0549dbc6`. Every claim about behavior carries one of these labels:

- **Fixture**: the [recovery fixtures](../../tests/e2e/recovery) interrupt the real code and check it.
- **Test**: an existing test, linked beside the claim, checks it.
- **Read**: traced by reading the code. Nothing has interrupted it.

A stable operation key is not proof that an effect happened once. The key only helps when the owner
records it before the effect and refuses to repeat an effect whose answer it doesn't have.

## The short version

- **Launches and prompts sent through the plugin host or Bots are not sent twice automatically.** When
  the answer is lost, the owner either finds the original result or holds the request as unknown.
- **Native Loops is an exception.** If a send writes the prompt and then fails, the driver opens a fresh
  session and sends it again, once. **Fixture**:
  [loop-send-exits.unit.test.ts](../../tests/e2e/recovery/loop-send-exits.unit.test.ts).
- **Not sending twice is not the same as recovering.** A one-off Pipeline can't start a worker again
  after its host restarts, and an owner's answer can be lost. See [Known gaps](#known-gaps).

## Four things that recover separately

| What               | What recovers it                                                                                                                                                                                                                  | What it doesn't restore                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Conversation       | The provider's own resume, and Quirky's journal of the chat                                                                                                                                                                       | A tool that was running, or files                           |
| Paused workflow    | The run, Workstream, job, Bot delivery or Loop row in its owner's database                                                                                                                                                        | The agent session, unless the row recorded it               |
| Tool invocation    | Nothing. A tool in flight is closed as `interrupted` or `unverifiable` and never run again ([stale-state settlement](../../src/main/native-chat/agent-session-wire/structured-agent-session-stale-state-settlement.ts)). **Read** | Any partial effect it had                                   |
| Workspace contents | A Git [checkpoint](../../src/main/native-chat/checkpoints/git-checkpoint-env.ts) or [turn tree](../../src/main/native-chat/turn-review/snapshots/turn-tree-refs.ts), only when a person rewinds. **Read**                         | Anything in a plain folder in a Loop, which has no snapshot |

Resuming one of these says nothing about the others. A resumed conversation can describe an edit that
is no longer on disk.

## Who owns each request

### Structured chat

|                     |                                                                                                                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The host's `agent-session-journal.db` ([schema](../../src/main/native-chat/agent-session-journal/journal-database-schema.ts))                                                                                                          |
| Stable key          | The client's operation id, which is also its message id, with a payload fingerprint                                                                                                                                                    |
| Write order         | Submission and receipt in one transaction → start the provider → dispatch row `pending` → provider call → `accepted`, `rejected` or `unknown`                                                                                          |
| Lease or generation | Runtime fence on every row ([write guards](../../src/main/native-chat/agent-session-journal/journal-write-guards.ts)), session [lease](../../src/shared/agent-session-lease-adjudication.ts), journal epoch                            |
| Recovery entry      | [Attach](../../src/main/native-chat/agent-session-wire/structured-agent-session-attach.ts), then [restart reconciliation](../../src/main/native-chat/agent-session-journal/journal-restart-reconciliation.ts) against provider history |
| Observations        | Provider history and relay replay                                                                                                                                                                                                      |
| Terminal states     | `accepted`, `rejected`. `unknown` stays open until evidence arrives                                                                                                                                                                    |

A message saved but never handed over becomes `rejected` and its text is kept. A message handed over
with no answer becomes `unknown` and isn't sent again. **Test**: W4′b and W4′c in
[accept-then-deliver](../../src/main/native-chat/agent-session-wire/structured-agent-session-accept-then-deliver.test.ts),
and [restart reconciliation](../../src/main/native-chat/agent-session-journal/journal-restart-reconciliation.spec.ts).

Two paths can send the same text under a new id. A queued card that is later proven undelivered goes back
to the queue, and a person can resend an unknown message after a hold
([send attempt](../../src/renderer/src/components/native-chat/structured-agent-session-send-attempt.ts)). **Read**

### Plugin jobs

|                     |                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The host's `plugins-data/workflows.sqlite` ([store](../../src/main/plugins/plugin-workflow-store.ts))                                                         |
| Stable key          | `(scope, operation)` for a job, `(scope, kind, operation)` and an input digest for an effect                                                                  |
| Write order         | Effect receipt `uncertain` → effect → receipt `applied` → job checkpoint                                                                                      |
| Lease or generation | 60-second job lease and a worker generation                                                                                                                   |
| Recovery entry      | `claim` in the store, driven by [plugin-workflows.ts](../../src/main/plugins/plugin-workflows.ts). It requeues expired jobs and jobs from an older generation |
| Observations        | None. Nothing looks up an `uncertain` receipt later                                                                                                           |
| Terminal states     | `done`, cancelled. `paused` after five attempts                                                                                                               |

### Host sessions that plugins start

|                     |                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The host's `plugin-sessions.json` and `plugin-session-sends.json` ([sessions owner](../../src/main/plugins/plugin-sessions-owner.ts)), and the [launch ledger](../../src/main/runtime/rpc/methods/agent-launch-replay.ts) |
| Stable key          | The launch id, and a request id derived from each send                                                                                                                                                                    |
| Write order         | Session row → ledger claim → launch → ledger result → session row. A send is `pending` → write → `sent`                                                                                                                   |
| Lease or generation | None. The ledger lets one caller claim an operation                                                                                                                                                                       |
| Recovery entry      | The plugin repeats the same operation                                                                                                                                                                                     |
| Observations        | The ledger's recorded result                                                                                                                                                                                              |
| Terminal states     | Launch succeeded or failed. A claimed launch with no result is refused as `agent_session_operation_unknown`                                                                                                               |

**Test**: [agent-launch-replay.test.ts](../../src/main/runtime/rpc/methods/agent-launch-replay.test.ts).

### Issues

|                     |                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The Issues plugin's own database                                                                                                                  |
| Stable key          | The workflow step attempt, or the work intent's operation id                                                                                      |
| Write order         | `dispatchedAttempt` saved → provider called → outcome saved ([launch reconcile](../../plugins/issues/src/workflows/workflow-launch-reconcile.ts)) |
| Lease or generation | Issue revision and approval                                                                                                                       |
| Recovery entry      | `operations.get` on the provider ([workflow providers](../../plugins/issues/src/workflows/workflow-providers.ts))                                 |
| Observations        | The Pipeline or Workstream receipt                                                                                                                |
| Terminal states     | Finished, failed. `reconciling` stays open and asks for attention after 10 minutes                                                                |

A manual start is sent again under the same id only when the provider answers `missing`
([work intents](../../plugins/issues/src/work-intents.ts)). **Read**

### Pipelines

|                     |                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The Pipelines plugin's runs and effect receipts ([run store](../../plugins/pipelines/src/engine/run-store.ts))                                              |
| Stable key          | `(project_key, operation_id, kind)`                                                                                                                         |
| Write order         | One-off receipt lookup → validation → Workstreams scope → run applied → receipt ([coordinator](../../plugins/pipelines/src/one-off/one-off-coordinator.ts)) |
| Lease or generation | Run revision, and the Workstreams scope lease                                                                                                               |
| Recovery entry      | Repeating the same operation. The [worker](../../plugins/pipelines/src/worker.ts) has no job that starts or binds a stage's worker                          |
| Observations        | None in production. `handleScopeEvent` exists and nothing calls it                                                                                          |
| Terminal states     | Completed, stopped                                                                                                                                          |

### Workstreams

|                     |                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The Workstreams plugin's records, receipts and scopes                                                                                                                                                                                                                |
| Stable key          | The operation id. A stage worker launches as `scope-worker:<operation>` and an orchestrator as `<operation>:orchestrator`                                                                                                                                            |
| Write order         | For a stage worker: receipt lookup → lease and worker limit → launch → session saved → receipt ([scope provider](../../plugins/workstreams/src/providers/scope-provider.ts)). For a new Workstream: the row and receipt commit first, then the orchestrator launches |
| Lease or generation | 60-minute [scope lease](../../plugins/workstreams/src/providers/scope-lease-ops.ts) and the host's execution lease, which is only in memory                                                                                                                          |
| Recovery entry      | `job.tick`, which delivers settled answers again under a stable delivery id                                                                                                                                                                                          |
| Observations        | The host's session records and the approval broker's events                                                                                                                                                                                                          |
| Terminal states     | Closed. A decision ends as `settled`                                                                                                                                                                                                                                 |

### Bots

|                     |                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| Storage owner       | `bot_deliveries` in the host's `bots.db`                                                                |
| Stable key          | `(bot_id, occurrence_key)`, and a `submission_id` for each send                                         |
| Write order         | Delivery saved → leased → `dispatching` → send → receipt found → `accepted`                             |
| Lease or generation | 120-second lease and an `epoch` that rises with each claim                                              |
| Recovery entry      | `recover` in [bot-delivery-drain.ts](../../src/main/bots/bot-delivery-drain.ts)                         |
| Observations        | The chat's receipt for that `submission_id`                                                             |
| Terminal states     | `accepted`, `dead`, `cancelled`. `unknown` waits for the owner, whose retry makes a new `submission_id` |

**Test**: in [bot-delivery-drain.test.ts](../../src/main/bots/bot-delivery-drain.test.ts), before intent is
"sends once a delivery claimed by a process that died before submitting", after the effect is "adopts its
receipt once", no evidence is "holds a send no receipt can prove as unknown until you decide", and after
acknowledgement is "leaves an accepted delivery alone after a restart".

### Heimdall

|                     |                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | `fork-heimdall/heimdall.db` ([ledger](../../src/main/fork-heimdall/ledger-lifecycle.ts)) and `orchestration.db`. They share no transaction                                   |
| Stable key          | A [request id](../../src/main/fork-heimdall/orchestration/orchestration-contract.ts) hashed from what is worked on, the action and its evidence                              |
| Write order         | `attempted` in the ledger → pending receipt, task and dispatch in one orchestration transaction → worker placed → receipt completed → `running`                              |
| Lease or generation | A 90-second [lease](../../src/main/fork-heimdall/lease-store.ts) on the workspace's file system, checked before acting rather than with the write, and a consumer generation |
| Recovery entry      | [kernel-service.ts](../../src/main/fork-heimdall/kernel-service.ts), then the first tick                                                                                     |
| Observations        | The orchestration receipt. A pending receipt is `operation-unknown` and never run again                                                                                      |
| Terminal states     | `landed`, `not-landed`. `indeterminate` stays open                                                                                                                           |

**Test**: "keeps operation_unknown unresolved and blocks a second dispatch" and "replays a crashed attempt
with the same request identity and charges exactly one turn" in
[dispatch-write-ahead.test.ts](../../src/main/fork-heimdall/orchestration/dispatch-write-ahead.test.ts).
Lease takeover: [lease-store.test.ts](../../src/main/fork-heimdall/lease-store.test.ts).

### Native Loops

|                     |                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | `fork-loops/loops.db` ([database](../../src/main/fork-loops/loop-database.ts))                                                                                                                                        |
| Stable key          | `(loop_id, n, attempt)`. It isn't passed to the agent or the runtime as an operation id                                                                                                                               |
| Write order         | Queue item taken → iteration row with an empty prompt → relaunch if needed → prompt text saved → send → check and checkpoint → iteration ended → queue item done ([driver](../../src/main/fork-loops/loop-driver.ts)) |
| Lease or generation | None                                                                                                                                                                                                                  |
| Recovery entry      | `start` in [loop-service.ts](../../src/main/fork-loops/loop-service.ts). It closes open iterations as `interrupted` and pauses the loop                                                                               |
| Observations        | Terminal activity and whether the process is alive                                                                                                                                                                    |
| Terminal states     | `completed`, `stopped`. `paused` can be resumed                                                                                                                                                                       |

After a host restart nothing runs until a person resumes, and resuming repeats the interrupted iteration.
**Test**: "pauses loops left running, closes their open iteration, and never auto-resumes" in
[loop-service.test.ts](../../src/main/fork-loops/loop-service.test.ts). While the host is running, a crashed
iteration is retried once, and a send that fails after writing counts as a crash.

## What providers can do

Keep provider differences in the adapters. `Demonstrated` means a test with recorded or fake provider
traffic checks Quirky's side. None of these ran against a live provider.

| Provider         | Resume a conversation                                                                       | Look up a sent message after a restart                                                                                 | Refuse a repeated message id                                                            |
| ---------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Claude           | Demonstrated ([test](../../src/main/claude/claude-structured-session-adapter.test.ts))      | Demonstrated, by content ([test](../../src/main/claude/claude-structured-history-window.test.ts))                      | Unknown                                                                                 |
| Codex            | Demonstrated ([test](../../src/main/codex/codex-structured-session-adapter.test.ts))        | Unavailable                                                                                                            | Unknown. Quirky [sends an id](../../src/main/codex/codex-structured-turn-steer.test.ts) |
| Mercury          | Demonstrated ([test](../../src/main/mercury-supervisor/mercury-supervisor-adapter.test.ts)) | Demonstrated, from its own record ([test](../../src/main/mercury/mercury-session-client.test.ts))                      | Demonstrated by that record                                                             |
| Pi               | Demonstrated ([test](../../src/main/pi/rpc-launch-resolution.test.ts))                      | Unavailable                                                                                                            | Unknown                                                                                 |
| OpenCode         | Unknown                                                                                     | Demonstrated: proves a message arrived, never that it didn't ([test](../../src/main/acp/acp-recovery-history.test.ts)) | Unknown                                                                                 |
| Grok             | Demonstrated ([test](../../src/main/acp/acp-structured-session-adapter-resume.test.ts))     | Unavailable                                                                                                            | Unknown                                                                                 |
| Other ACP agents | Unknown for each agent                                                                      | Unavailable                                                                                                            | Unknown                                                                                 |

A relay can also keep a provider process alive while the desktop app restarts, so no resume is needed.
Demonstrated for [Claude](../../src/main/claude/claude-relay-connection.test.ts),
[Codex](../../src/main/codex/codex-structured-relay.test.ts) and
[ACP agents](../../src/main/acp/acp-kept-prompt.test.ts) except Antigravity. Unavailable for Pi and for the
headless server. Structured chats run only on the host that owns them, so SSH is unavailable.

## Exit-point matrix

The fixtures run the packaged Issues, Pipelines and Workstreams workers as separate processes against the
real plugin host, with a temporary profile, a fake clock and a counted agent runtime at the outer edge.

| Exit point             | What has been saved                                  |
| ---------------------- | ---------------------------------------------------- |
| Before intent          | Nothing on the host                                  |
| After intent           | The host recorded the launch and hasn't performed it |
| After the side effect  | The session is running and its result isn't recorded |
| Before acknowledgement | The result is recorded and the caller hasn't heard   |

All results below are **Fixture**. "Sessions" is how many actually started across the first try, the
restart and one retry.

| Request                                                                     | Lost          | Before intent                       | After intent                        | After the side effect                                        | Before acknowledgement          |
| --------------------------------------------------------------------------- | ------------- | ----------------------------------- | ----------------------------------- | ------------------------------------------------------------ | ------------------------------- |
| [One-off worker](../../tests/e2e/recovery/worker-launch-exits.unit.test.ts) | Host          | 0 sessions, retry refused           | 0 sessions, retry refused           | 1 session, not bound to the run                              | 1 session, not bound to the run |
| One-off worker                                                              | Plugin worker | 1 session, bound by the retry       | Not simulated                       | Not simulated                                                | 1 session, retry refused        |
| One-off worker                                                              | Reply         | Not applicable                      | Not applicable                      | 1 session, held as unknown, bound when evidence arrives late | 1 session, retry refused        |
| One-off worker                                                              | Scope lease   | Not applicable                      | Not applicable                      | 1 session, not bound even with late evidence                 | Not applicable                  |
| [Direct Workstream](../../tests/e2e/recovery/workstream-route.unit.test.ts) | Host          | 0 sessions, still reads as starting | 0 sessions, still reads as starting | 1 session, not bound                                         | 1 session, not bound            |
| Direct Workstream                                                           | Reply         | Not applicable                      | Not applicable                      | 1 session, stopped with a request to check running sessions  | Not simulated                   |
| Owner's answer, already read by Workstreams                                 | Host          | 1 prompt                            | 1 prompt                            | 1 prompt                                                     | 1 prompt                        |
| [Plugin job](../../tests/e2e/recovery/plugin-job-exits.unit.test.ts)        | Host          | 1 session, started by the retry     | 0 sessions, held as unknown         | 1 session, held as unknown                                   | 1 session, reused by the retry  |

The one-off worker's host rows run for a local folder, a local worktree and a simulated remote owner, with
the same results. No row in this table has two sessions or two prompts. The Loops fixture does: a send that
fails after writing delivers two prompts, and one that fails before writing delivers one. Temporarily breaking the host's receipt check,
launch id or send id made these tests fail with a second session or prompt, or a rejected retry.

### The installed Issues to Pipeline to Workstreams path

[one-off-route.unit.test.ts](../../tests/e2e/recovery/one-off-route.unit.test.ts) counts runs separately from
sessions.

| Route                              | Runs | Sessions | What it reports                 |
| ---------------------------------- | ---- | -------- | ------------------------------- |
| Issues one-off, local folder       | 1    | **0**    | `active`                        |
| Issues one-off, Git project        | 0    | 0        | `reconciling`                   |
| Manual one-off, each kind of owner | 1    | 0        | No automated start, as intended |
| Direct Workstream                  | 0    | 1        | One bound orchestrator          |

The first row is the failing control: the coordinator reports success and no session exists.
`assertStartedWorkHasOneSession` in [work-counters.ts](../../tests/e2e/recovery/work-counters.ts) rejects it,
and accepts the same run once a worker is bound.

### Reusing the counters

FAB-168 and FAB-169 can use the same fixture. `countWork` returns runs created, launch requests, sessions
started, sessions bound to a run or a Workstream, and prompts delivered, each counted by distinct id.

- For FAB-168, replace `launchStageWorker` in
  [plugin-work-routes.ts](../../tests/e2e/recovery/plugin-work-routes.ts) with the production caller, then
  expect the first row above to pass `assertStartedWorkHasOneSession`.
- For FAB-169, change the expectation in "settles a Pipeline gate in Workstreams without moving the run".

## What the fixtures simulate

- **Host exit.** The plugin workers are killed for real. The host half drops its memory and reopens the same
  files inside the test process, so a torn write in the operating system isn't covered.
- **Agent runtime.** Launches and prompts are counted in memory, following the rules of the launch ledger. No
  provider or agent process starts.
- **One-off stage launch.** No production code starts a stage's worker, so the test calls `PipelineEngine`
  itself. The rows show what the host and Workstreams do with that request, not a shipped path.
- **Remote owner.** A second host profile called as a paired device. The network between two hosts isn't
  simulated.
- **Plugin jobs.** The scheduler and store are real. The path to the store's thread is redirected so it can
  run from source.

## Running them

The [Recovery fixtures](../../.github/workflows/recovery-fixtures.yml) workflow runs the matrix and publishes
it with the list below in the run summary. The `recovery-observations` artifact holds every counter.

To run one file:

```sh
QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts \
  tests/e2e/recovery/worker-launch-exits.unit.test.ts
```

Use the Node version in `package.json`. On Node 22, `node:sqlite` cuts text at a zero byte, which the launch
ledger's keys contain, so existing ledger tests fail.

## Known gaps

Observed by a fixture or test and left as they are:

- **An Issues one-off reports `active` with no session** (FAB-168), and an answered Pipeline gate never moves
  its run (FAB-169).
- **A host restart strands a running one-off.** The execution lease is only in memory and nothing takes it
  again, so even the owner's retry is refused.
- **A retry after a lost launch reply is refused by the worker limit** before the recorded launch is looked up,
  so the session stays unbound.
- **An owner's answer is lost** if the host exits after accepting it and before Workstreams reads it. The
  question stays open with no card, because Workstreams doesn't submit open approvals again.
- **A Workstream whose host exits during startup** reads as active, with no session and no reason.
- **Issues can't start a Workstream.** It sends `worktreeName` and `branchName`, which the
  [work-start contract](../../plugins/workstreams/src/contracts/work-start-v1.ts) rejects.
- **Issues can't start a one-off for a Git project.** The plan carries no workspace.
- **The Pipelines panel can't start a one-off.** `handlePanelAction` in
  [worker.ts](../../plugins/pipelines/src/worker.ts) closes its database before the work finishes.
- **Repeating a stage launch lists the same session twice** on the stage
  ([stage-launch.ts](../../plugins/pipelines/src/engine/stage-launch.ts)).
- **Native Loops can send a prompt twice** when a send fails after writing. The Loop sends no operation id, and
  [the driver](../../src/main/fork-loops/loop-agent-session.ts) treats a
  send error as a crash, unless the prompt only stalled or a person was typing.

## Unknowns

Nobody has shown these either way. Don't build on them.

- Structured chat: whether a queued card that is proven undelivered is delivered once through the whole path.
- Structured chat: what a real process kill leaves between the dispatch row and the provider write.
- Structured chat: what a headless server restart leaves in the middle of a dispatch.
- Providers: whether Claude, Codex, Pi, OpenCode, Grok or another ACP agent refuses a repeated message id.
- Providers: whether OpenCode and each ACP agent other than Grok resumes a conversation after a restart.
- Heimdall: whether pausing or disarming during a worker start can record a false failure and later start a second worker.
- Heimdall: whether a dispatch that names a model or effort is refused on replay because the saved request omits them.
- Heimdall: whether an owner brief, or a message to a worker, is sent twice when the host exits before recording it.
- Heimdall: whether a worker's question can be lost when the host exits while saving it.
- Native Loops: what a kill between two steps of an iteration leaves, including lost steering notes and an agent with no loop.
- Native Loops: whether quitting during a check marks its queue item done.
- Pipelines: whether a changed run revision after a launch leaves the session unbound.
- Remote owners: what a dropped connection between two real hosts leaves. The fixtures call a second host directly.
- All plugin stores: whether a power loss, rather than a process exit, keeps the last committed write.
