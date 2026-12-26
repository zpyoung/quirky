# Recovery guarantees

What survives when Quirky, a plugin worker or a reply is lost part way through a request, and which
component decides what happens next.

Traced at `7647ad3e`. Every claim about behavior carries one of these labels:

- **Fixture**: the [recovery fixtures](../../tests/e2e/recovery) interrupt the real code and check it.
- **Test**: an existing test, linked beside the claim, checks it.
- **Read**: traced by reading the code. Nothing has interrupted it.

A stable operation key is not proof that an effect happened once. The key only helps when the owner
records it before the effect and refuses to repeat an effect whose answer it doesn't have.

## The short version

- **Launches and prompts sent through the plugin host or Bots are not sent twice automatically.** When
  the answer is lost, the owner either finds the original result or holds the request as unknown.
- **Native Loops pause when they can't tell whether a prompt arrived.** A send that fails once the prompt may
  have reached the agent is not repeated until a person resumes. **Fixture**:
  [loop-send-exits.unit.test.ts](../../tests/e2e/recovery/loop-send-exits.unit.test.ts).
- **A one-off Pipeline binds its one stage agent, or says it couldn't confirm it.** An unanswered launch is
  saved, asked again under the same id and never reported as an agent at work, and its stage can't be advanced
  meanwhile. On a stage with a handoff, a report from the agent sends the request again at once. **Fixture**:
  [worker-launch-exits.unit.test.ts](../../tests/e2e/recovery/worker-launch-exits.unit.test.ts).
- **Stopping a one-off stops its agent before its workspace is freed.** While the host can't confirm the stop,
  the run stays stopped, the workspace stays held and the release is retried. **Fixture**:
  [one-off-stop.unit.test.ts](../../tests/e2e/recovery/one-off-stop.unit.test.ts).

## Four things that recover separately

| What               | What recovers it                                                                                                                                                                                                                                                                                                                                                                                                                              | What it doesn't restore                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Conversation       | The provider's own resume, and Quirky's journal of the chat                                                                                                                                                                                                                                                                                                                                                                                   | A tool that was running, or files                                                |
| Paused workflow    | The run, Workstream, job, Bot delivery or Loop row in its owner's database                                                                                                                                                                                                                                                                                                                                                                    | The agent session, unless the row recorded it                                    |
| Tool invocation    | Nothing. A tool in flight is closed as `interrupted` or `unverifiable` and never run again ([stale-state settlement](../../src/main/native-chat/agent-session-wire/structured-agent-session-stale-state-settlement.ts)). **Read**                                                                                                                                                                                                             | Any partial effect it had                                                        |
| Workspace contents | A Git [checkpoint](../../src/main/native-chat/checkpoints/git-checkpoint-env.ts) or [turn tree](../../src/main/native-chat/turn-review/snapshots/turn-tree-refs.ts), only when a person rewinds. The saved versions of Pi's own edits, when a person [undoes them](#undoing-pis-edits). A Loop [checkpoint](../../src/main/fork-loops/loop-checkpoints.ts), when a person applies it or the loop's policy allows automatic recovery. **Test** | Anything in a plain folder in a Loop, except outputs its checkpoint policy names |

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

**Fixture**: in [chat-send-exits.unit.test.ts](../../tests/e2e/recovery/chat-send-exits.unit.test.ts), a message
and a queued card each lose the answer after the provider has the text, to a host restart or a timeout. The
provider gets the text once, the chat keeps it as `unknown`, and replaying the same request sends nothing.

Two paths can send the same text under a new id. A queued card that is later proven undelivered goes back
to the queue, and a person can resend an unknown message after a hold
([send attempt](../../src/renderer/src/components/native-chat/structured-agent-session-send-attempt.ts)). **Read**

#### Undoing Pi's edits

An undo in a Pi-Bolt chat takes back only the edits whose saved versions prove what Pi wrote. The host that
owns the files previews and applies it, and a client sends back only the id of the preview it was shown.

- **Write order.** Take the [workspace restore fence](../../src/main/native-chat/checkpoints/workspace-restore-fence.ts)
  that rewind and Loops use → read the files, unsaved text and versions again and compare them with the preview →
  save the undo as `applying` with a copy of each file about to change → write each file only if it still
  holds what was read → save `undone` and the note to the agent together → tell the chat.
- **When it stops.** Anything that changed since the preview means no file is written. A file whose later edits
  overlap Pi's, or one Pi created that has changed, is left alone and named before the person confirms. A write
  that fails puts every file back, except those edited meanwhile, which are listed in `differs`. The open
  windows hold their saves for ten seconds, so an undo that isn't ready to write within eight of them writes
  nothing and says that it took too long.
- **Asked twice.** A second press, a resend after a lost answer and a repeat after a restart all get the first
  answer. Without a stored answer, the preview is gone too, so nothing is written.
- **After an exit.** An undo still `applying` is put back when the host starts, or when its folder can be reached
  again. The chat says so once it opens. The copies stay readable until the chat's newer undos need the
  room or the chat is deleted.
- **Afterwards.** The chat's checks are looked at again, so a pass on the undone edit goes stale, and the agent
  hears of the undo with the next message. Nothing is sent by itself, and the conversation stays where it was.

**Test**: [turn-undos.test.ts](../../src/main/native-chat/turn-review/undo/turn-undos.test.ts) and
[structured-agent-session-turn-undo.test.ts](../../src/main/runtime/rpc/methods/structured-agent-session-turn-undo.test.ts).
The [undo cases](../../config/scripts/pi-bolt-probe/turn-undo-cases.mjs) of the Pi-Bolt compatibility workflow run it
on edits of the real programs, and kill it between any two writes.

#### Starting a stalled chat fresh

"Start fresh" makes a new Pi-Bolt chat for the request a stalled one is on. It is a new session, never a
branch, so none of the old conversation is in it. The host that runs the chat owns the
[start](../../src/main/native-chat/fresh-start/fresh-start-records.ts), and a client sends back only the id
of the preview it was shown.

- **Write order.** Compare the preview → save the start as `preparing`, with the ids of the new chat and its first
  message → stop the old agent with proof that it ended → compare again → carry the goal, pins, checks and what
  corrections have used → create the chat and its first message together → `started` → tell the old chat.
- **What the new agent gets.** One [handoff](../../src/packages/plugin-sdk/handoff.js) ahead of the first
  message, made from the files as they are when it goes out. A check result for other files is left out. Claims
  nobody verified are labelled, and what the old agent wrote is never quoted.
- **How much of it.** 48,000 characters of the request, 32,000 of what the person added to it and 24,000 of their
  earlier messages, with the newest kept. A longer message loses its middle, with a mark there. The preview counts
  what is cut and what is left out. Pins and the goal keep the limits they have in every chat.
- **When it holds.** A file the person named has changed, is missing or can't be read: nothing is sent, the chat
  names the file, and sending again accepts the files as they are. A missing file is looked for again each time.
- **Who else worked for it.** Specialists, consults and a debate of the old chat are stopped too, outside its lane,
  because a debate may be waiting for that lane. The new chat waits until each of their programs is proven gone. If one
  isn't, nothing is started and the person can try again. Their answers stay on the cards of the old chat. What
  specialists cost counts for the new one, and so do the consults, though that number is kept in memory only.
- **A chat that a loop pays for.** The new chat is filed with that loop before it is made, so a restart finds it or
  proves that it never was. The old chat stays counted once. The loop never refuses the person, and one that has
  ended pays for nothing more. **Test**: [loop-chat-payer.test.ts](../../src/main/fork-loops/loop-chat-payer.test.ts).
- **Asked twice.** A second press, another device or a retry gets the chat that exists. Corrections, time and
  cost already used stay used, also when the new chat is deleted and the request is started once more.
- **A chat that a plugin bounded.** A read-only chat stays read-only, without the person's own settings. A limit on
  time or cost ends with the old chat, as it does for a fork, because only a person can start fresh, and the preview
  says so. A chat with bounds from a newer Quirky, which this one can't read, is neither started fresh nor forked.
- **After an exit.** Before the chat was created, the next press goes on with the same ids. After it, a first
  message that never went out is a queued card, and whichever message goes first takes the handoff. An exit between
  Pi taking the handoff and the host noting it can give the agent the handoff twice.
- **Afterwards.** The old chat and the files stay as they are. An answer that arrives late for its stopped agent
  changes neither chat.

**Test**: [fresh-start](../../src/main/native-chat/fresh-start) and
[check-corrections.test.ts](../../src/main/native-chat/check-plan/check-corrections.test.ts). The
[fresh start cases](../../config/scripts/pi-bolt-probe/fresh-start-cases.mjs) of the Pi-Bolt compatibility workflow, and
its [cases with specialists](../../config/scripts/pi-bolt-probe/fresh-start-delegation-cases.mjs),
run it on the real programs with a stand-in model, and kill the host around each write.

#### Asking the owners of a change

With Pi-Bolt's `ownership` module on, the chat's host asks the Ownership plugin about the chat's files. The
plugin's `ownership.db` owns the change, questions and answers. The chat's bridge records keep only the
[state](../../src/main/native-chat/change-ownership/ownership-state.ts) that leads back to them.

- **What is kept.** The ID of the change, what the files were when the chat began, the plan, which question was sent for which files, the
  areas that need a decision and those left to specialists.
- **After an exit.** The review is read again by the ID of the change, and what needed a decision holds the work until then. A
  question that was sent isn't sent again for the same files, and the limit of 12 a day still counts.
- **An exit between asking and noting it.** The plugin has the question, and its review says that it is waiting, so nobody is asked
  twice. The daily count can miss it.
- **When the plugin can't answer.** The areas that needed a decision stay open as unavailable. If it never said which those are, the
  whole change does. Nothing passes until it answers.
- **When the change was closed meanwhile.** An area left to specialists moves on to the next change, unless a person closed it.

**Test**: the [restart case](../../config/scripts/pi-bolt-probe/issue-restart-cases.mjs) of the Pi-Bolt ownership workflow. It
loses the reply to an agent start with the packed Issues, Pipelines, Workstreams and Ownership plugins, restarts them and the chat's
host, and counts the runs, the starts and the owners asked. It stops the workers and replaces the host's objects; the app itself doesn't run.

### Pi Durable chats

A [Pi Durable](pi-durable-decision.md#who-owns-a-session-and-what-wakes-it) chat has a second database, the worker's own.
Quirky's journal owns what the chat shows. The worker's `session.sqlite` owns the tasks. The message's id is the same
in both, and the worker repeats everything after the last entry the journal has saved.

|                     |                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The worker's `session.sqlite`, in a folder of the host that runs the chat ([storage](../../src/main/pi-durable/durable-session-storage.ts))                                                           |
| Stable key          | The Quirky message id with an input digest, mapped to its conversation, submission and task                                                                                                           |
| Write order         | Schedule raised → message and digest in one transaction → acknowledgement → journal row → replay position                                                                                             |
| Lease or generation | The chat's fence, an operating-system lock, and a generation that every transaction checks ([owner](../../plugins/pi-durable/worker/session-owner.mjs))                                               |
| Recovery entry      | [Wake schedule](../../src/main/pi-durable/durable-wake-schedule.ts), at startup, after a worker dies and when a wait is over. Then the same reconciliation as any chat, against the worker's receipts |
| Observations        | Receipts by message id                                                                                                                                                                                |
| Terminal states     | As for any chat. An edit nobody can prove waits for a person                                                                                                                                          |

**Fixture**: [run-ownership-cases.mjs](../../config/scripts/pi-durable-prototype/run-ownership-cases.mjs) kills the real host
and the real worker around the save of a message in each database, a model's answer, an edit, a Stop and a wake. No case
kills one between a journal row and the replay position.

### Plugin jobs

|                     |                                                                                                                                                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The host's `plugins-data/workflows.sqlite` ([store](../../src/main/plugins/plugin-workflow-store.ts))                                                                                                                                                                                   |
| Stable key          | `(scope, operation)` for a job, `(scope, kind, operation)` and an input digest for an effect, which also saves its [effect identity](../../src/packages/plugin-sdk/effect-receipts.d.ts). A wait and its signal use the plugin installation, project, operation, occurrence and attempt |
| Write order         | Effect receipt `uncertain` → effect → receipt `applied` → job lease check → job checkpoint. An effect proven never sent is saved as `failed`. `jobs.wait` saves the checkpoint, the wait and the parked job in one transaction, and `jobs.signal` saves the signal and its wake in one  |
| Lease or generation | 60-second job lease and a worker generation                                                                                                                                                                                                                                             |
| Recovery entry      | `claim` in the store, driven by [plugin-workflows.ts](../../src/main/plugins/plugin-workflows.ts). It requeues expired jobs and jobs from an older generation, and wakes waits past their deadline                                                                                      |
| Observations        | None for an effect: nothing looks up an `uncertain` receipt, so [the shared rule](../../src/main/plugins/plugin-effect-receipts.ts) holds it as unknown. A wait is settled by a signal or its deadline, and its wake repeats until the next checkpoint                                  |
| Terminal states     | `done`, cancelled. `paused` after five attempts. A wait ends as `signal`, `timeout` or `cancelled`                                                                                                                                                                                      |

### Plugin waits on a CI check

|                     |                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Storage owner       | The same store as plugin jobs ([check waits](../../src/main/plugins/plugin-check-waits.ts))                                                                                          |
| Stable key          | The key of the job wait it feeds, bound to one provider, repository, run, attempt, check and revision                                                                                |
| Write order         | Wait and parked job in one transaction → provider read → evidence saved → workspace and published head read again → signal, wake and `delivered` in one transaction                  |
| Lease or generation | The task generation that the plugin's controller reports. A later one cancels earlier waits and wakes                                                                                |
| Recovery entry      | [The reconciler](../../src/main/plugins/plugin-check-reconciler.ts), on the plugin scheduler's tick. The host has no webhook endpoint, so it reads again instead of replaying events |
| Observations        | Provider reads only. Evidence older than 5 minutes, and a woken job whose workspace was read over a minute ago, are checked again before the job starts                              |
| Terminal states     | `delivered`, or `closed` with a reason and no wake                                                                                                                                   |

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

A chat that a plugin starts with `sessions.chats@1` doesn't use the launch ledger. The session row is written
first, and the chat's ID and its first message's ID come from it. The chat and that message are saved in one
transaction, so a repeat after an exit finds the whole chat or starts it. An exit before the prompt was handed
over leaves it as a card in the chat, and the repeat answers `promptDelivered: false`. The row stays when the
chat is stopped, also because the plugin lost access, so a later repeat still finds the first chat. The agent's
reply and how its turn ended are read from the chat's journal, so they survive a stop and an exit.
**Test**: [plugin-chat-sessions.test.ts](../../src/main/plugins/plugin-chat-sessions.test.ts).

A chat started with `sessions.limits@1` keeps its limits, its deadline and why it ended on its record. The
reason is saved before the first stop, so an exit in between can't start the agent again. The stop is tried
again after 1, 5 and 15 seconds and then every minute, until the process is proven gone. Such a chat never runs
in the background service and is stopped on quit. After a crash the next start of Quirky stops an agent that was
left behind. Nothing starts when an earlier turn's cost is unknown. An older version of Quirky ignores the
limits: if a person writes in the chat there, its agent runs without them.
**Test**: [plugin-chat-limits.test.ts](../../src/main/plugins/plugin-chat-limits.test.ts).

A chat started with `sessions.isolated@1` says so on its record from the first write, so no restart runs its
agent with the person's own settings. Each start checks again that this is possible and starts nothing if it
isn't. A version of Quirky that can't read this on the record doesn't start the chat; one from before
`sessions.limits@1` starts it as an ordinary chat if a person writes in it.
**Test**: [plugin-chat-isolation.test.ts](../../src/main/plugins/plugin-chat-isolation.test.ts).

A chat started with `sessions.readOnly@1` says that on its record too, from the first write, and each start
gives its agent only the tools that read. A version of Quirky that knows `sessions.isolated@1` or
`sessions.limits@1` but not this doesn't start the chat. An older one starts it as an ordinary chat in "Ask"
if a person writes in it. If the agent came with other tools, that is saved before its process is let go, so
nothing starts it again, also after a restart.
**Test**: [plugin-chat-read-only.test.ts](../../src/main/plugins/plugin-chat-read-only.test.ts).

A message that a plugin sends with `sessions.continue@1` gets its ID in `plugin-chat-continues.json` before it is
sent, and the chat saves it before its agent starts. A repeat after an exit sends it under that ID or finds it
there, so it is sent once. A lower cost limit is saved on the chat's record only after the agent that ran with the
old one is proven gone, and before the message is sent. The limit asked for at the start stays beside it, so a
repeat of the start is still known.
**Test**: [plugin-chat-continues.test.ts](../../src/main/plugins/plugin-chat-continues.test.ts).

`sessions.receipt` reads what became of a launch without repeating it. An agent the host stopped
because its plugin lost access stays on record in `plugin-session-stops.json`
([receipts](../../src/main/plugins/plugin-session-receipt.ts)). **Test**: "remembers a stopped agent
across a restart until the operation launches again" in
[plugin-session-receipt.test.ts](../../src/main/plugins/plugin-session-receipt.test.ts).

### Child work of a plugin run

A plugin that requires `sessions.children@1` saves its run's children in
[plugin-child-task-store.ts](../../src/main/plugins/plugin-child-task-store.ts), beside its jobs.

- **An exit during a child's launch leaves one session and one reservation.** The attempt is saved before the
  launch and carries the launch's operation ID, so the host finds the session again after a lost answer.
  **Fixture**: [child-task-exits.unit.test.ts](../../tests/e2e/recovery/child-task-exits.unit.test.ts).
- **A cancel is saved before anything is stopped.** After an exit the plugin has to send it again. Usage is
  charged once whatever is repeated. **Fixture**: the same file.
- **A child the host can't see keeps its run open and its workspace held.** That covers a chat without a status,
  an unreachable host and a terminal that is no longer listed. It also covers an agent that sleeps in its
  terminal: a cancel stops it only if it can close that pane, because opening the pane resumes it. **Test**:
  [plugin-child-tasks.test.ts](../../src/main/plugins/plugin-child-tasks.test.ts).
- **A lost lease doesn't free a workspace.** Another lease on it is refused until the writer is proven to have
  stopped, and the lost lease admits no new child. **Test**: the same file.
- **What is learned about a child can arrive in any order and more than once.** **Test**:
  [child-task-contract.test.ts](../../src/shared/child-task-contract.test.ts).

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

`operations.get` version 2 on Pipelines also says whether a committed run's stage agent is `saved`,
`pending`, `confirmed`, `refused` or `unknown`. A start reviewed in the Issues picker reads it: an unconfirmed
agent keeps the issue reserved. Saved workflows don't, so a workflow run shows `active` for a run whose agent
isn't confirmed yet. **Read**

### Pipelines

|                     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The Pipelines plugin's runs and effect receipts ([run store](../../plugins/pipelines/src/engine/run-store.ts))                                                                                                                                                                                                                                                                                                                                                                                 |
| Stable key          | `(project_key, operation_id, kind)`. A stage's agent launches under an id hashed from its run, stage, attempt, round and role, plus the stage's session count when it revises earlier work                                                                                                                                                                                                                                                                                                     |
| Write order         | One-off receipt lookup → validation → start intent → Workstreams scope → run applied ([coordinator](../../plugins/pipelines/src/one-off/one-off-coordinator.ts)). For a stage agent: launch intent → Workstreams → session and intent settled together ([stage launch](../../plugins/pipelines/src/engine/stage-launch.ts)). For an answer: run saved → scope report and release if it finished → cursor saved. For a decision: request saved on the run → Workstreams → card saved on the run |
| Lease or generation | Run revision, and the Workstreams scope lease                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Recovery entry      | `job.tick` in the [worker](../../plugins/pipelines/src/worker.ts). It starts the agent a running one-off still lacks, under the same launch id, sends any running run's saved decision request again, retries the release of any ended run Workstreams hasn't confirmed, and reads new answers                                                                                                                                                                                                 |
| Observations        | [Scope events](../../plugins/pipelines/src/worker-scope-events.ts) from Workstreams, read from a saved cursor. Nothing looks up a launch whose answer was lost except by sending the saved request again, and one with [exact copies](../../plugins/pipelines/README.md#what-a-new-session-inherits) only while Project Resources still allows them                                                                                                                                            |
| Terminal states     | Completed, stopped                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Workstreams

|                     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | The Workstreams plugin's records, receipts and scopes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Stable key          | The operation id. A stage worker launches as `scope-worker:<operation>` and an orchestrator as `<operation>:orchestrator`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Write order         | For a stage worker: receipt lookup → lease → request noted → earlier stage agent ended → worker limit → launch → session and receipt saved together ([worker start](../../plugins/workstreams/src/providers/scope-worker-start.ts)). For a stopped one-off: agents stopped → claim and scope released → host lease released ([release](../../plugins/workstreams/src/providers/scope-lease-ops.ts)). For a new Workstream: the row and receipt commit first, then the orchestrator launches. One started from saved resources notes its request before it makes the home folder ([resource start](../../plugins/workstreams/src/providers/resource-start-provider.ts)) |
| Lease or generation | 60-minute [scope lease](../../plugins/workstreams/src/providers/scope-lease-ops.ts), renewed each time the run uses it, and the host's execution lease, which is only in memory and is renewed or taken again before a worker starts or a stage check reads                                                                                                                                                                                                                                                                                                                                                                                                            |
| Recovery entry      | `job.tick`, which delivers settled answers again under a stable delivery id, moves a question its liaison can no longer answer in time to you, asks open questions again after a restart, acknowledges each owner answer it has saved and [retries saved agent stops](../../plugins/workstreams/src/providers/scope-worker-stop.ts)                                                                                                                                                                                                                                                                                                                                    |
| Observations        | The host's session records and the approval broker's events. The host's answer to a first orchestrator launch is kept as a receipt, even when the Workstream changed meanwhile ([coordinator launch](../../plugins/workstreams/src/domain/coordinator-launch.ts)). Without one, `operations.get` 2 says `unknown`. An accepted owner answer stays on the host's Needs you item until it is acknowledged                                                                                                                                                                                                                                                                |
| Terminal states     | Closed. A decision ends as `settled`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### Work started from saved resources

|                     |                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Storage owner       | `starts` in the Project Resources plugin's `project-resources.db` ([start store](../../plugins/project-resources/src/store/start-store.ts))                                                                                    |
| Stable key          | `start:` and the digest of what the person reviewed. Every retry and every owner uses it                                                                                                                                       |
| Write order         | Draft → everything checked again → `sending` → one request to the session host, New loop or Workstreams → the outcome and its backlinks in one transaction ([commands](../../plugins/project-resources/src/start-commands.ts)) |
| Lease or generation | None. A second press joins the first one in the same worker, and the row only changes from the state it was read in. A draft ends when its project was taken back from the plugin, also once it is given again                 |
| Recovery entry      | `starts.check`, which only asks the owner. A person can send it again once the owner has nothing of it, between one minute and one day after it was sent, while the draft is valid                                             |
| Observations        | `sessions.receipt`, `sessions.loopStart` or Workstreams' `operations.get` 2                                                                                                                                                    |
| Terminal states     | `applied`, `refused`, `canceled`. `unknown` stays open until its owner answers                                                                                                                                                 |

A lost answer leaves the start `sending` or `unknown`, never a draft again. **Test**: "is only looked up after its
answer was lost" in [start-commands.test.ts](../../plugins/project-resources/src/start-commands.test.ts), with the
owners mocked.

**Fixture**: [resource-start-exits.unit.test.ts](../../tests/e2e/recovery/resource-start-exits.unit.test.ts) runs the
real owners and counts the agents and "Used in" entries of each start. A task runs in a folder and an investigation in
a worktree, with the same results:

| Lost before, during or after the launch                | Agents                               | "Used in"                    | What the person reads                                        |
| ------------------------------------------------------ | ------------------------------------ | ---------------------------- | ------------------------------------------------------------ |
| Host, worker or reply, before the launch was asked for | 0, then 1 when sent again            | 0, then 1                    | Unknown for a minute, then not started and can be sent again |
| Host or reply, once the host recorded the launch       | 0                                    | 0                            | Unknown, never offered again                                 |
| Host or reply, once the agent runs                     | 1                                    | 0, then 1 with late evidence | Unknown until the evidence arrives                           |
| Host, worker or reply, once the launch was answered    | 1                                    | 1                            | Started                                                      |
| The command's time limit, during a slow launch         | 1                                    | 1                            | Asked to start, then started                                 |
| The plugin's worker, during the launch                 | 1, stopped by the host               | 0                            | Started, then stopped                                        |
| New loop: worker or reply, once it opened              | 0, then 1 when Start loop is pressed | 0, then 1                    | Sent to New loop                                             |
| New loop: host, once it opened                         | 0                                    | 0                            | As not started, and the old dialog starts nothing            |
| New loop: host or reply, once its agent runs           | 1                                    | 0                            | Unknown, never offered again                                 |
| Workstream: worker or reply, once it was created       | 1 coordinator                        | 1                            | Its coordinator started                                      |
| Workstream: host, while its folder is made             | 0                                    | 0                            | Unknown, never offered again                                 |
| Workstream: host, once its coordinator runs            | 1 coordinator                        | 1                            | Its coordinator isn't confirmed                              |

Two presses at the same time start one agent for every kind of start.

### Workspace presets

|                     |                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | `preset_runs`, `preset_run_steps` and `preset_slots` in `project-resources.db` ([slot store](../../plugins/project-resources/src/store/preset-slot-store.ts))                                                                                                                                                                |
| Stable key          | One slot for each preset, workspace and step, whichever run asks. It holds the operation ID of a tab or shell, or the ID of an agent's start. The host makes the tab's ID from the operation, so the same operation names the same tab after a restart                                                                       |
| Write order         | Reviewed preview → run and all its steps in one transaction → for each step: slot claimed as `sending` → one `workspaceTabs` call → slot and result in one transaction ([dispatch](../../plugins/project-resources/src/preset-dispatch.ts)). An agent's slot is claimed in the transaction that marks its start as `sending` |
| Lease or generation | None. A slot only changes from the state it was read in. A run ends for good when its preset was edited or deleted, its workspace is gone, or the project was taken back from the plugin, also once it is given again                                                                                                        |
| Recovery entry      | `presets.resume`, after someone presses Continue or Try again. Nothing goes on by itself. Continue opens what was never tried and only looks for what lost its answer                                                                                                                                                        |
| Observations        | `workspaceTabs.find`, which reads the saved tab layout and asks the window about pages. For an agent, the same as above                                                                                                                                                                                                      |
| Terminal states     | `opened`, `reused`, `shown`, `started`, `closed`. `unknown` stays open until its tab is found or someone tries it again. A terminal can't be tried again after a day                                                                                                                                                         |

**Fixture**: [preset-run-exits.unit.test.ts](../../tests/e2e/recovery/preset-run-exits.unit.test.ts) runs the real
worker, host contract and layout rules, and counts tabs, shells and agents. A preset of a file and a page is opened in
a folder and in a worktree, with the same results:

| Lost while the preset opened                          | Right afterwards                    | After Continue, Try again and a second run |
| ----------------------------------------------------- | ----------------------------------- | ------------------------------------------ |
| Host, worker or reply, once the run was saved         | No tab, both waiting                | 1 tab each                                 |
| Host, worker or reply, once the first tab was claimed | No first tab, its answer unknown    | 1 tab each                                 |
| Host or reply, once the first tab opened              | 1 first tab, its answer unknown     | 1 tab each                                 |
| Host, worker or reply, before that answer was saved   | 1 first tab, its answer unknown     | 1 tab each                                 |
| Host, worker or reply, once that answer was saved     | 1 first tab, the second one unknown | 1 tab each                                 |

| Lost while something started                                 | Right afterwards                       | After a second and a third run           |
| ------------------------------------------------------------ | -------------------------------------- | ---------------------------------------- |
| Terminal: host, worker or reply, before its shell started    | 0 shells, unknown                      | 1 shell, once someone confirms it again  |
| Terminal: host or reply, once its shell ran                  | 1 shell, unknown                       | 1 shell, found                           |
| Terminal: host, worker or reply, before its answer was saved | 1 shell, unknown                       | 1 shell, found                           |
| Agent: host or reply, once it ran                            | 1 agent, unknown, no other one offered | 1 agent, found once its evidence arrived |

When only the reply is lost, the same command still opens the tabs after it.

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
acknowledgement is "leaves an accepted delivery alone after a restart". Those start a new chat. **Fixture**: a
send into an existing chat that loses its answer, to a host exit or an error, is sent once, then accepted from
the chat's journal or held as `unknown`
([bot-send-exits.unit.test.ts](../../tests/e2e/recovery/bot-send-exits.unit.test.ts)).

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

**Fixture**, with the real orchestration database and a counted terminal:

| What is interrupted                                                                                                                          | Result                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [Host exit after a worker starts](../../tests/e2e/recovery/heimdall-dispatch-exits.unit.test.ts): named model or not, new or reused terminal | 1 worker and 1 prompt. The saved start receipt is adopted |
| Pause or disarm while a worker is starting                                                                                                   | 1 worker and 1 prompt. The finished start is recorded     |
| [Host exit while a worker's question or escalation is saved](../../tests/e2e/recovery/heimdall-worker-request-exits.unit.test.ts)            | It is still raised                                        |
| [Host exit or lost reply after an owner's reply is typed](../../tests/e2e/recovery/heimdall-owner-exits.unit.test.ts)                        | Typed once. The stall is handed to you                    |
| [Host exit or lost reply after the owner's brief is delivered](../../tests/e2e/recovery/heimdall-owner-exits.unit.test.ts)                   | Sent once. Waited for as sent, then the usual re-wake     |

### Native Loops

|                     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage owner       | `fork-loops/loops.db` ([database](../../src/main/fork-loops/loop-database.ts))                                                                                                                                                                                                                                                                                                                                                                                   |
| Stable key          | `(loop_id, n, attempt)`. It isn't passed to the agent or the runtime as an operation id                                                                                                                                                                                                                                                                                                                                                                          |
| Write order         | Queue item taken → iteration row with an empty prompt → relaunch if needed → prompt text saved → send → check and checkpoint → iteration ended → queue item done ([iteration run](../../src/main/fork-loops/loop-iteration-run.ts)). An adaptive loop adds: signals measured → observations saved → decision saved → acted on, and an item with its own evidence is done only after that decision ([runner](../../src/main/fork-loops/loop-objective-runner.ts)) |
| Lease or generation | None for iterations. A restore holds the [workspace restore fence](../../src/main/native-chat/checkpoints/workspace-restore-fence.ts) that native chat rewind uses, and raises the loop's `restore_epoch`                                                                                                                                                                                                                                                        |
| Recovery entry      | `start` in [loop-service.ts](../../src/main/fork-loops/loop-service.ts). It closes open iterations as `interrupted` and pauses the loop. A restore left at `applying` is put back before anything else touches the loop                                                                                                                                                                                                                                          |
| Observations        | Terminal activity and whether the process is alive. Adaptive loops also store each measurement with the workspace state it describes; a state no one can confirm after a restart is measured again                                                                                                                                                                                                                                                               |
| Terminal states     | `completed`, `stopped`. `paused` can be resumed                                                                                                                                                                                                                                                                                                                                                                                                                  |

A queue item goes back to pending instead of done when its agent printed `LOOP_BLOCKED` or `LOOP_DECIDE`.

A loop that a plugin filled in is recorded in `fork-loops/start-drafts.json` right before its agent starts, and
that record is never removed, so one draft starts at most one agent
([start drafts](../../src/main/fork-loops/loop-start-drafts.ts)). If the host can't tell whether the loop ran,
the plugin is told `unknown`. **Test**: "never starts again after a launch that failed" in
[loop-start-drafts.test.ts](../../src/main/fork-loops/loop-start-drafts.test.ts).

After a host restart nothing runs until a person resumes, and resuming repeats the interrupted iteration.
An adaptive loop measures first and may finish without repeating it. With protected paths it always repeats
it if its prompt may have reached the agent, and checks what every attempt since the last settled iteration
touched.
**Test**: "pauses loops left running, closes their open iteration, and never auto-resumes" in
[loop-service.test.ts](../../src/main/fork-loops/loop-service.test.ts), and "reproduces every stored decision
after a restart" in
[loop-objective-runner.test.ts](../../src/main/fork-loops/loop-objective-runner.test.ts). A queue item
stays in flight until its iteration's end is saved, so quitting during the check repeats the same item. An
adaptive item with its own evidence also stays in flight while it is measured, and is measured again after a
resume. **Test**: "repeats the same queue item after quitting during its check" in
[loop-service.test.ts](../../src/main/fork-loops/loop-service.test.ts), and "leaves the item %s for the
resumed loop" in
[loop-objective-runner.test.ts](../../src/main/fork-loops/loop-objective-runner.test.ts). While the host is running,
a crashed iteration is retried once. So is a send that provably wrote nothing, unless a dialog in the agent held it
back: then the loop asks for you and waits. Any other failed send pauses the
loop as `unverifiable`, and resuming sends the prompt again. **Test**: "after %s, %s leaves the outcome unknown" in
[loop-agent-session.test.ts](../../src/main/fork-loops/loop-agent-session.test.ts).

A loop allowed to resume at a usage-limit reset waits without creating a Needs you item and starts its next
iteration once, a minute after the reset. A pause, a stop or a time cap during the wait holds. **Test**:
[loop-limit-wait.test.ts](../../src/main/fork-loops/loop-limit-wait.test.ts).

An adaptive loop also keeps a [budget ledger](../../src/main/fork-loops/loop-budget-ledger.ts) and its
[attempts](../../src/main/fork-loops/loop-attempt-recording.ts) in the same database. A Standard loop writes
neither.

- **Order**: budget reserved → prompt built → budget checked again and marked sent → prompt written →
  iteration, cost and attempt saved in one transaction. The budget is reserved before an agent is launched.
- **Two connections**: each step loads and saves the ledger in one immediate transaction, so only one of
  them can take the last allowance.
- **After a restart**: `start` gives back what was only reserved. What was sent becomes `uncertain`. It keeps
  its iteration, frees its slot and is never sent again. Its cost and time stay unknown until a later
  reading or a person's answer. An unknown amount is never counted as zero, and a cap on it pauses the loop.
- **After a failed write**: the loop pauses as crashed. If what it held couldn't be let go either, resuming
  the loop does what `start` does after a restart.
- **Late usage**: every reading is a session's running total, so reading one twice charges it once, also
  after the loop has stopped. The newest turn is read again even when it was already measured. A total
  that leaves out an unpriced model, or work outside the workspace, is stored as partial and never closes
  a cost.
- **Earlier spending**: a loop that gets a budget after it has run keeps its known cost. Each iteration
  nobody could price is listed on its own, and a cost cap asks about it before the next turn.
- **Limits**: iterations are checked before a prompt is sent. Cost is checked between turns, so one turn can
  pass the cap. Time is too, unless it's required: the turn is then interrupted 30 seconds before the
  limit, and its terminal is closed if it goes on. When the host can't confirm that the process ended, the
  loop pauses with `turn-did-not-stop` and keeps the turn's budget held. The agent may then still be
  running past the limit. Resuming or stopping the loop lets go of the hold and leaves the time unknown.
  A host that can't end a turn refuses a required time limit.
- **Unknown time**: a required time limit holds everything a lost turn was allowed. When that leaves no
  room for another turn, the loop asks for the turn's time before it goes on.
- **Own agent**: a loop refuses its own agent when it tries to loosen a limit, accept usage, answer a
  decision, restore a checkpoint, choose between results, keep a worse result over one, or, while the loop waits for a person, such as
  after a pause the owner made, resume it or record an effect. It may resume after a crash, a restart,
  a usage limit or a failed measurement, because that only tries the same step again under the same limits.
  It can't when nobody knows what came of the last prompt, because that prompt could be sent twice.
  A pause or stop someone asked for is stored first, so it still counts when a restart or a lost send ends the turn.
  Agents that its agents started through Quirky count as its own.
  This is not a security boundary. A process that hides which terminal it runs in and calls between
  iterations aren't detected.
- **Started agents**: an adaptive loop pays for the agents that its agents
  [start through Quirky](../../src/main/fork-loops/loop-nested-work.ts): pipeline stages, plugin chats, workers
  and their follow-ups, and launches and new chats from the CLI. The payer is saved before the agent starts, and stays the same when the plugin
  asks later from its own timer. Asking for the same start twice charges it once. A start that a crash lost is
  looked up by its operation. If nobody can say what became of it, its cost is unknown and it isn't started again.
- **Limits on started agents**: no new one starts once the loop has ended, is paused, has used up its cost limit,
  or can't tell what finished work cost. Pi's automatic corrections follow the same rule. Work that is already
  running can pass the limit. With a cost limit, the loop waits for started agents before it checks its goal or goes
  on. One that nobody can recognize any more counts as working for another minute. A person's own start from Quirky or a paired device is never refused, and continuing a run after its loop ended
  is no longer charged to the loop. Their time isn't counted. If Quirky could never read its loops since it
  started, none of them runs, so agents and pipelines start as if no loop paid for them.
- **Stopping started agents**: "Stop now" stops them too, "after this iteration" doesn't. A stop asked before a
  restart is asked once more after it. When nothing proves that an agent ended, the budget says that it may
  still be running. One that is only found later is stopped then. Usage that arrives later is still charged. Once
  an agent has rested for a minute after its loop ended, what anyone asks of it next is no longer the loop's.
- **Why it waits**: the host describes it from what it stored
  ([recovery state](../../src/main/fork-loops/loop-recovery-state.ts)). A prompt that reached the agent, or may
  have, before a restart, a lost connection or a failure of the host is uncertain until a person resumes. One that
  was never sent isn't. An agent that the loop or its last race started and nobody can see is counted, and `unknown`
  when its records can't be read. When it was lost isn't stored, so no time is given. A resume that would only
  pause the loop again isn't offered: at a limit that is used up, or while a race result is applied.
- **Not counted**: Codex and Pi subagents, a program or agent that an agent starts itself in a plain terminal, a
  worker on another computer, the agents of an automation that an agent makes or runs, and a prompt or message sent
  to a terminal or chat that was open already and isn't one of the loop's.
  Another loop that an agent starts has its own allowance. After a restart the loop is paused, and agents
  that its interrupted turn starts before the loop is resumed aren't counted.

**Test**: "claims nothing about a prompt that was never sent" and "keeps agents nobody can see apart from none and
from unreadable" in [loop-recovery-state.test.ts](../../src/main/fork-loops/loop-recovery-state.test.ts),
"keeps the open attempt unmeasured and frees its slot", "lets go of the slot on resume" and
"charges usage read after a stop once, and starts nothing" in
[loop-budget-restart.test.ts](../../src/main/fork-loops/loop-budget-restart.test.ts), "keeps holding a turn
whose agent may still be running, and asks about it on resume" in
[loop-budget-ledger.test.ts](../../src/main/fork-loops/loop-budget-ledger.test.ts), "gives the last allowance to one of two connections" in
[loop-budget-store.test.ts](../../src/main/fork-loops/loop-budget-store.test.ts), and "charges a nested pipeline and a Pi
correction once each after their loop was stopped" in
[loop-nested-work.test.ts](../../src/main/fork-loops/loop-nested-work.test.ts).

#### Loop checkpoints

An adaptive loop with `config.checkpoints` files a checkpoint for each state it measures, and names three
of them per objective revision and evidence scope: the baseline, the latest, and the best that met every
constraint. A commit by itself never makes a result the best. The policy is off unless someone sets it.

- **What a checkpoint holds.** In Git, a tree kept by a ref under `refs/quirky/loop-checkpoints/`, so
  untracked files are included and ignored ones are not. Files the policy names as `outputs` are copied to
  `fork-loops/artifacts/`, which also works in a plain folder. Each entry says what it can't bring back,
  such as links, submodules and files over 5 MB.
- **Who owns a change.** A file is the loop's own when every change since the checkpoint fell inside a
  finished iteration with no other agent, loop or Quirky editor save seen in the workspace. Quirky can't
  tell a save from another editor, or a command in a plain terminal, from the agent's work during an
  iteration. The state before an automatic restore is itself a checkpoint, so such an edit can be brought back.
  Another agent counts when its workspace is the same folder, or a folder workspace that overlaps it. One that
  sends no status reports counts only in the same workspace, and only if its terminal shows it at work when an
  iteration starts or ends. A file git may have ignored at the checkpoint is never taken for the loop's own,
  because no tree says whether it was already there. An iteration whose send couldn't be confirmed, or whose
  live agent a stop couldn't interrupt, never counts as finished.
- **Write order of a restore.** Take the fence → read everything again and compare it with the preview →
  copy each file about to change → save the restore as `applying` → write each file only if it still holds
  what was read → save `applied`, the new epoch and the step together. The index and `HEAD` are never written.
- **When it stops.** A file that someone else shares, a protected path, unsaved editor text, or anyone at
  work in the workspace means nothing is written, and the restore is filed as `conflict` with its diff. The
  loop's own agent counts as at work while the loop is paused with `turn-did-not-stop`. An
  automatic restore also stops if the loop was paused, stopped or edited while it waited for the fence. A
  failure part-way puts every file back.
- **After an exit.** A restore still `applying` is undone, except in files edited since. Those are listed in
  `differs`, and their earlier content stays in `fork-loops/artifacts/`.
- **After a restore.** Measurements from before it are refused, the state is measured again, and spent
  iterations, time and money still count. If the same files no longer measure as well, that checkpoint is
  withdrawn, and later results are compared with the best one that is left. Commits and reported effects are
  listed, not undone.
- **Asking first.** With `recovery: 'ask'`, the loop pauses and proposes a restore of the files only it changed.
  The host keeps the preview's token with the proposal, so approving restores exactly what was shown, and a
  file changed since then makes it fail with nothing written. An approval while anyone is at work in the
  workspace is refused, and the question stays open. The approval is saved before the restore starts.
  After an exit the restore's own row says how it ended: `applied`, `failed` when it was put back or never
  began, or `unknown` until that is settled. A person's own restore withdraws the proposal in the same
  transaction, and neither can start while the other runs. The loop stays paused either way. Needs you
  offers only to stop such a loop, and the avatar never resumes past a question or a worse result by itself.
- **Retention.** A loop keeps the files of the baseline and best of its current objective and of its last 20
  checkpoints. A goal with trade-offs also keeps the preferred result and the newest 50 a person could still
  prefer. Thirty days after a loop ends, its files go and the records stay. The result a person chose is the
  exception: its files stay, also when it no longer qualifies, until they choose another or clear the choice.
  A loop left paused keeps its files. The record of who changed what covers the last 500 iterations; going back further asks first.
  `quirky loop restore --export` writes to `fork-loops/restored/`, which Quirky never cleans up.

**Test**: [loop-checkpoints.test.ts](../../src/main/fork-loops/loop-checkpoints.test.ts),
[loop-result-comparison.test.ts](../../src/main/fork-loops/loop-result-comparison.test.ts),
[loop-restore-decision.test.ts](../../src/main/fork-loops/loop-restore-decision.test.ts) and
[loop-restore-limits.test.ts](../../src/main/fork-loops/loop-restore-limits.test.ts).

#### Loop handoffs

A loop with `config.handoff` decides what each new session inherits through the
[handoff contract](../../src/packages/plugin-sdk/handoff.d.ts), in place of `sessionPolicy`. It is off unless
someone sets it, and with it off nothing here applies.

- **A new attempt is not a resume.** A replacement always gets a new `(n, attempt)` and is told what earlier
  attempts left open. The loop never replays a tool call or a suspended turn.
- **Write order.** Policy and manifest saved as `prepared` → relaunch → pane saved on the loop, then
  `launched` → prompt and the notes it carries saved → `sending` → write → `sent`
  ([records](../../src/main/fork-loops/loop-handoff-records.ts)).
- **After an exit.** A session in `launched` was sent nothing, so the next attempt uses it, unless an
  attempt crashed in it. From `sending` on it may have the prompt, so it is closed and replaced, the user's notes go
  back in the queue, and the replacement is told that the earlier attempt's outside effects are unresolved. An exit
  after the agent process starts and before its pane is saved on the loop still leaves an agent with no loop.
- **Two sessions at once.** If the replaced session can't be closed, the loop pauses as `handoff` and nothing is
  sent to the new one until the old one is gone.
- **When it pauses.** A withdrawn or changed checkpoint, a missing or changed required input, or a limit whose
  spend is unknown pauses the loop with the reason. The queue item stays taken for the next attempt.
- **Exact copies.** The approved text is read from Project Resources again before every session and every prompt,
  and only the copy named by its ID, revision and digest is passed on. Changing or removing the source doesn't
  matter. Once a required copy is deleted, expired or withdrawn, no new session gets the task; what an earlier one
  was given stays on record. A required copy that Project Resources can't confirm within 5 seconds pauses the
  loop too.
  Every worker of a race gets the copies the first one got, or isn't started. A required copy that can't be
  confirmed keeps the race from starting. If one is lost after a worker began, that worker's result is still
  checked, nothing else starts, and a person chooses.
  **Fixture**, for loops and pipelines:
  [frozen-input-handoff.unit.test.ts](../../tests/e2e/recovery/frozen-input-handoff.unit.test.ts).
- **What carries over.** Iterations, active time, cost, approvals and the agent's launch options stay on the loop
  row; no handoff resets them.
- **With a budget.** The attempt's budget is reserved before the handoff is prepared, and all sessions spend one
  ledger. A pause as `handoff` gives the reservation back and files the attempt as `interrupted` at no cost. When
  the budget refuses the prompt itself, the new session and the user's notes wait for the next attempt. The loop's
  own agent can't resume a `handoff` pause.
- **What isn't isolated.** A new session opens in the same folder and no provider reports what it remembers, so
  every fresh handoff records `workspace_shared` and `memory_not_verified`.

**Test**: [loop-iteration-handoff.test.ts](../../src/main/fork-loops/loop-iteration-handoff.test.ts) and
[loop-paid-handoff.test.ts](../../src/main/fork-loops/loop-paid-handoff.test.ts).

#### Pipeline handoffs

A stage with `handoff` replaces its agent after a failed check, a send-back or a lost session, under the same
contract. Without it, a one-off keeps the agent it has. Coordinators start a workstream's agents, so this covers
one-off runs only.

- **Write order.** Launch intent, and on the stage which start it belongs to, in one write → `scope.startWorker` →
  session and intent settled together ([start](../../plugins/pipelines/src/engine/stage-launch.ts)). The intent is
  the one every stage has. It alone says what was asked and whether it was answered; the stage keeps only which
  intent it waits on and what a handoff adds: the steering notes, the number of asks and what was reported meanwhile.
- **After an exit.** The next tick sends the saved intent again without reading its inputs or settings again, and
  Workstreams answers with the same receipt. One session starts.
- **A report before the answer.** A hand-over or review that names an unanswered start shows that its agent is at
  work, so the intent is sent again at once ([repeat](../../plugins/pipelines/src/engine/stage-launch-repeat.ts)).
  The report counts only if that is answered. Otherwise the agent is told to try again, as on every other stage,
  because an agent that Workstreams has no record of can't be stopped when the next one starts.
- **No answer.** After the fifth ask ([limit](../../plugins/pipelines/src/engine/unconfirmed-start.ts)) the owner is
  asked. **Try again** starts another agent under a new operation ID, and **Skip stage** goes on to the next stage.
  Before either starts an agent, the given-up intent is sent one last time. If it is answered, Workstreams ends that
  agent first. If not, it may go on running, and the card said that only the owner can close it. Its late reports are
  refused, and the intent stays unknown, which is what happened. **Fixture**:
  [handoff-launch-exits.unit.test.ts](../../tests/e2e/recovery/handoff-launch-exits.unit.test.ts).
- **Saved text.** The intent is kept apart from the run, so no tool answers with its text. The text is deleted once
  the start is answered, was asked for that last time, or the run ends. One whose exact copy was refused is deleted
  when the owner's card is saved on the run, so a lost card or reply neither keeps the text nor asks twice.
  **Test**: [pipeline-exact-copies.unit.test.ts](../../tests/e2e/pipeline-exact-copies.unit.test.ts).
- **Late results.** Once the start is saved, a hand-over or review naming an older handoff is refused
  ([check](../../plugins/pipelines/src/engine/stage-handoff-late-results.ts)). An agent that leaves its ID out is
  not recognized as late.
- **A lost agent.** Workstreams records `scope.worker.ended` once per session, after two background passes in a row
  read it as ended ([check](../../plugins/workstreams/src/providers/scope-worker-endings.ts)). The first reading and
  the event are saved, so a restart in between neither loses the proof nor reports the session twice. Pipelines then
  starts one replacement, or asks the owner once `limits.relaunches` is used up. Workers it asked to stop, released
  leases and closed scopes are never reported. Nor is an agent that sleeps in its terminal, because opening the
  terminal resumes it. A stage without a handoff ignores the event. An end that comes before its
  start is confirmed is kept with the start and applied to the session. **Fixture**:
  [lost-worker.unit.test.ts](../../tests/e2e/recovery/lost-worker.unit.test.ts).
- **Stop during a start.** The run is read again after the handoff is prepared, and a stopped run starts nothing.
- **Unresolved effects.** A replacement is told about them and told not to repeat them. No provider reports them
  to Pipelines yet; the test uses the contract's fixture.

**Test**: [pipeline-handoff.unit.test.ts](../../tests/e2e/pipeline-handoff.unit.test.ts),
[owner answers](../../tests/e2e/pipeline-handoff-owner-answers.unit.test.ts),
[sides and rounds](../../tests/e2e/pipeline-handoff-sides.unit.test.ts),
[unconfirmed starts](../../tests/e2e/pipeline-handoff-unconfirmed-start.unit.test.ts) and
[their receipts](../../tests/e2e/pipeline-handoff-launch-receipts.unit.test.ts).

#### Progress advice

A loop with `config.referee` and a pipeline stage with `referee` ask the shared
[referee contract](../../src/packages/plugin-sdk/referee.d.ts) after an attempt whether the approach still pays
off. It is off unless someone sets it. With `advise`, nothing here changes what either engine does.

- **Write order.** Advice, veto and cost saved → acted on. After an exit in between, the engine goes on by its own
  rules, except that a loop still passes an advised reset to the next session. The outcome is added after the next
  attempt. A stall card that can't be filed is recorded as `resource_unavailable`, and the stage goes on.
- **One reset per decision.** A reset goes only through the adaptive handoff, and only to the first session after
  the advised attempt. If that session is lost, the engine's own rule picks the next one. Advice about one queue
  item never decides what the next item's session inherits. A loop files each reset in its budget ledger. Once
  `budget.maxResets` is used, an advised reset pauses the loop as `no-progress` instead. New sessions that
  `sessionPolicy` or another handoff policy starts don't count.
- **Approaches.** With `advise`, a loop compares its attempts by what their agents said and which files they changed.
  Saying it differently never makes a repeat look new. With `act` it leaves them out, because the rules would then
  name courses a loop can't take (`pivot`, `rotate`, `explore`) instead of a reset or a question.
- **Trade-offs.** The referee and the adaptive handoff read a result as the loop's comparison ranks it: better or
  worse only when nothing about it is uncertain. A trade, an overlap or a missing reading is unknown, which is
  neither a gain nor a stall. Repeated readings of one result are one attempt, and advice waits until they are in.
- **Unread constraints.** While a constraint can't be read, no result is better or worse. A repeated failure of
  another check still counts as a stall. A Complete goal is judged on its required signals and its constraints,
  and a better number that breaks a constraint is no gain. The adaptive handoff reads an attempt the same way.
- **Going back.** Only through the checkpoint restore and its fence, to the best verified checkpoint, and only in a
  loop whose policy may restore by itself. Never over a result a person chose, or to one that only traded one
  number for another.
- **Stops and edits.** The run or loop is read again after the answer. A stop, pause or edit in between is a veto.
- **Limits.** Advice comes after the objective, caps, protected paths and a loop's own no-progress rule. That rule
  pauses after three iterations without a change, so turn it off to leave a stall to the referee.
- **Not covered.** A provider's cost is on the record but isn't added to a loop's or run's own cost.

**Test**: [loop-referee.test.ts](../../src/main/fork-loops/loop-referee.test.ts),
[loop-result-progress.test.ts](../../src/main/fork-loops/loop-result-progress.test.ts),
[loop-unread-limit.test.ts](../../src/main/fork-loops/loop-unread-limit.test.ts),
[loop-paid-handoff.test.ts](../../src/main/fork-loops/loop-paid-handoff.test.ts) and
[progress-referee.unit.test.ts](../../tests/e2e/progress-referee.unit.test.ts).

#### Rechecks after a repair

A pipeline stage with `recheck` has its check repeated when a later stage is about to pass on changed work. It is
off unless a definition sets it.

- **Write order.** The recheck is saved as `running` → the check runs → its result and outcome are saved together.
  After an exit in between it is `interrupted`, counts towards `max`, and the next hand-over starts another.
- **Late results.** The run, its attempt, the workspace and the workstream's members are read again after the check.
  If any moved, the result is recorded as `discarded` and passes nothing.
- **Going back.** Proof belongs to a commit and its check inputs, not to a session. A workspace back at a proven
  commit reuses that result. A failure at a commit stands until the work changes or the owner asks to try again.
- **Not covered.** Pipelines has no checkpoint restore of its own, so this is tested with Git commits. No check
  runs on a folder workspace, so the owner's answer for its stage stands.

**Test**: [pipeline-stage-rechecks.unit.test.ts](../../tests/e2e/pipeline-stage-rechecks.unit.test.ts) and
[pipeline-restored-commit.unit.test.ts](../../tests/e2e/pipeline-restored-commit.unit.test.ts).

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

## What an operator can do

An open run that is waiting says why in Pipelines, under Run History, on the desktop, a paired desktop, a
browser and a phone. `runs_get` returns the same state as `recovery`
([contract](../../src/packages/plugin-sdk/recovery-state.d.ts)). It names the item, its receipt or decision,
when Quirky looks again, and what can be done:

| Action                                    | What it does                                                                                                                                                                           | Desktop | Paired device | Command line    |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------- | --------------- |
| Check again (`runs_recover`, `reconcile`) | Repeats the same saved operation, or reads its answer. It never starts a second operation. Only a person can start the next stage's agent with it, since that ends the agent before it | Yes     | Yes           | Yes             |
| Run the check again                       | Repeats a stage check that the host cut off, or one a person repeated that did not pass. Offered only when no unconfirmed agent could be at work                                       | Yes     | Yes           | No              |
| Stop pipeline                             | Ends the run and releases its workspace                                                                                                                                                | Yes     | No            | Use `runs_stop` |

- **An action only works on what its reader saw.** It carries the item's version. If recovery or another device
  got there first, nothing happens and the reader gets the current state. **Fixture**:
  [run-recovery-actions.unit.test.ts](../../tests/e2e/recovery/run-recovery-actions.unit.test.ts).
- **A command line on a paired computer counts as a command line.** Neither it nor an agent can prove that a
  person asked, so `runs_recover` never repeats a check, and `runs_stop` stops a run from both. **Fixture**: the
  same file.
- **A repeated check that doesn't pass stays explained.** Its result goes to the person who asked, not to the
  stage's agent, so the run says that until an agent hands the stage over again. One that never began again still
  reads as cut off. **Test**:
  [pipeline-check-retry.unit.test.ts](../../tests/e2e/pipeline-check-retry.unit.test.ts).
- **An earlier stage's check says so.** A run says when that check is running again, when it no longer passes or
  can't be confirmed, and when it has run as often as the pipeline allows. Running a cut-off check again counts the
  repeat that was cut off, and only the owner's answer allows one more. **Test**:
  [pipeline-recheck-recovery.unit.test.ts](../../tests/e2e/pipeline-recheck-recovery.unit.test.ts).
- **A start nobody heard of stays in sight.** A stage held by an earlier stage's start says so, and checking again
  repeats that same start first. While Project Resources doesn't confirm its exact copies, the run names that instead,
  and the owner is asked after five tries. A stopped run keeps saying that its agent may be open. **Test**:
  [pipeline-run-recovery-state.unit.test.ts](../../tests/e2e/pipeline-run-recovery-state.unit.test.ts).
- **Two devices acting at once act once.** The others are told it is in progress or has changed. **Fixture**: the
  same file.
- **A waiting run adds no alert.** A question keeps its one Needs You item, and checking it again files no second
  one. **Fixture**: the same file.
- **A run never points to a card that isn't there.** While a question hasn't reached Needs You, the run says to
  allow Workstreams to ask, to answer in Workstreams, or that Quirky will try again. **Test**:
  [pipeline-run-recovery-state.unit.test.ts](../../tests/e2e/pipeline-run-recovery-state.unit.test.ts).
- **Unknown stays unknown.** Evidence that can't be read is shown as out of reach, and a count nobody keeps as
  not tracked. A run that isn't waiting still says how many of its requests were never answered. **Test**:
  [pipeline-run-recovery-state.unit.test.ts](../../tests/e2e/pipeline-run-recovery-state.unit.test.ts).
- **A panel that can't reach its host keeps what it last read, says how old it is and offers nothing.** A device
  that loses access to the project stops showing the run. **Test**:
  [pipeline-run-recovery-panel.unit.test.ts](../../tests/e2e/pipeline-run-recovery-panel.unit.test.ts).

An adaptive loop says why it waits in its loop panel, on the desktop and a paired desktop, and in
`quirky loop show`. Its snapshot carries the same state as `recovery`. A Standard loop has none.

| Action                        | What it does                                                  | Names what was read | Desktop and paired desktop | Command line        |
| ----------------------------- | ------------------------------------------------------------- | ------------------- | -------------------------- | ------------------- |
| Answer the open decision      | Applies or declines the change, and leaves the loop paused    | The decision's ID   | Yes                        | `loop decide`       |
| Say what unmeasured work used | Counts the amount against the limit                           | The operation's ID  | Yes                        | `loop accept-usage` |
| Resume                        | Goes on, and may send a prompt again whose outcome is unknown | The loop's revision | Yes                        | `loop resume`       |
| Stop                          | Ends the loop for good                                        | The loop's revision | Yes                        | `loop stop`         |

- **An action read before the loop changed is refused.** A setting, a pause or an answer to a decision, a race or
  unmeasured usage counts as a change. Resume and stop fail with `loop_changed`, start and end
  nothing, and the reader gets the current state. Without `--revision`, `loop stop` ends the loop as it is now.
  An ended loop can't be resumed. **Test**: "refuses an action read before the host restarted, and starts or ends
  nothing" and "refuses a stop read before another device sent" in [loop-recovery-state.test.ts](../../src/main/fork-loops/loop-recovery-state.test.ts).
- **An outage changes neither the decision nor the budget.** Nothing pressed while the host was away is sent
  later. **Test**: [paired-loop-controls.spec.ts](../../tests/e2e/paired-loop-controls.spec.ts).
- **An older host keeps its result.** The panel and the command line say in the same words that it can't explain
  the wait, and send it no revision that it would refuse. **Test**:
  [loop-older-paired-host.spec.ts](../../tests/e2e/loop-older-paired-host.spec.ts).

## Exit-point matrix

The fixtures run the packaged Issues, Pipelines, Project Resources and Workstreams workers as separate processes against the
real plugin host, with a temporary profile, a fake clock and a counted agent runtime at the outer edge.

| Exit point             | What has been saved                                  |
| ---------------------- | ---------------------------------------------------- |
| Before intent          | Nothing on the host                                  |
| After intent           | The host recorded the launch and hasn't performed it |
| After the side effect  | The session is running and its result isn't recorded |
| Before acknowledgement | The result is recorded and the caller hasn't heard   |

All results below are **Fixture**. "Sessions" is how many actually started across the first try, any restart,
two rounds of every background job, and the owner repeating the same start.

| Request                                                                     | Lost          | Before intent                       | After intent                        | After the side effect                                       | Before acknowledgement         |
| --------------------------------------------------------------------------- | ------------- | ----------------------------------- | ----------------------------------- | ----------------------------------------------------------- | ------------------------------ |
| [One-off worker](../../tests/e2e/recovery/worker-launch-exits.unit.test.ts) | Host          | 1 session, bound                    | 1 session, bound                    | 1 session, held, bound when evidence arrives late           | 1 session, bound               |
| One-off worker                                                              | Plugin worker | 1 session, bound by the job         | Not simulated                       | Not simulated                                               | 1 session, bound               |
| One-off worker                                                              | Reply         | 1 session, bound by the job         | 1 session, bound by the job         | 1 session, held, bound when evidence arrives late           | 1 session, bound               |
| One-off worker                                                              | Scope lease   | Not applicable                      | Not applicable                      | 1 session, lease renewed and bound with late evidence       | Not applicable                 |
| [Direct Workstream](../../tests/e2e/recovery/workstream-route.unit.test.ts) | Host          | 0 sessions, still reads as starting | 0 sessions, still reads as starting | 1 session, not bound                                        | 1 session, not bound           |
| Direct Workstream                                                           | Reply         | Not simulated                       | Not simulated                       | 1 session, stopped with a request to check running sessions | Not simulated                  |
| Owner's answer, already read by Workstreams                                 | Host          | 1 prompt                            | 1 prompt                            | 1 prompt                                                    | 1 prompt                       |
| [Plugin job](../../tests/e2e/recovery/plugin-job-exits.unit.test.ts)        | Host          | 1 session, started by the retry     | 0 sessions, held as unknown         | 1 session, held as unknown                                  | 1 session, reused by the retry |

The one-off worker's host rows run for a local folder, a local worktree and a simulated remote owner, with
the same results. Nothing in this table has two sessions or two prompts, although the background job asks for a
held launch again by itself. The host's "after intent" row replays because the fixture's ledger has made no
claim yet; the real ledger claims first and would hold that launch as unknown. Giving each request a new launch or send id, or skipping the host's receipt check,
made these tests fail with a second session or prompt.

A plugin job's effect keeps its result when the job lease expires during the effect, though the old lease
can't move the job on. Changed input under the same operation id is refused. A receipt written by an older
release, or one saved under a stricter policy, is never sent again. **Test**: in
[plugin-workflow-store.test.ts](../../src/main/plugins/plugin-workflow-store.test.ts). A start the host proves
it never made runs on the retry, and one that failed without that proof stays unknown. **Fixture**:
[plugin-job-exits.unit.test.ts](../../tests/e2e/recovery/plugin-job-exits.unit.test.ts). A revoked grant stops
the result from being saved, so the effect stays unknown once the same set of grants is restored. The launch and
send ports report a refused source as never sent, and a launch or send that fails afterwards stays unknown.
**Test**: [plugin-workflow-ports.test.ts](../../src/main/plugins/plugin-workflow-ports.test.ts), with the session
host and the launcher mocked.

A [plugin job that waits](../../tests/e2e/recovery/plugin-job-exits.unit.test.ts) for a signal was also
interrupted by a host exit. The engine here is a counted fixture, because no bundled plugin waits yet. **Fixture**:

| Host exit                                       | Wakes handed to the job     | Times the engine applied it |
| ----------------------------------------------- | --------------------------- | --------------------------- |
| Before or after the wait commits                | 1                           | 1                           |
| Before or after the signal commits              | 1, the sender sending again | 1                           |
| After the wake, before or after the engine acts | 2, identical                | 1                           |
| After the checkpoint                            | 1                           | 1                           |

A [job waiting for a CI check](../../tests/e2e/recovery/check-wait-exits.unit.test.ts) was interrupted before its
evidence was saved, between evidence and wake, and after the wake. Each time the engine applied the result once
and no agent started. A branch force-pushed while the host was off got no wake. The provider is a fixture. **Fixture**

Three results sit outside the table:

- **Loops.** A send that fails after writing delivers one prompt and pauses the loop. One that fails before writing
  is retried and delivers one. Both also [record spans](../../tests/e2e/recovery/loop-send-spans.unit.test.ts),
  including those after the paused loop is resumed. The
  [Code Intelligence plugin](../../plugins/code-intelligence/README.md#observed-paths) matches them to the source.
- **Restart, pressed by the owner.** If the host exits before a direct Workstream's first session is titled,
  Restart starts a second one. Once it has its title, Restart finds it and refuses.
- **A coordinator or liaison asleep in its terminal** isn't replaced while opening the terminal would resume
  it. Restart refuses and names the terminal to open or close, and a liaison whose start is repeated is kept.
  `sessions.stop` closes the terminal, also after an app restart, and fails if it can't. **Tests**:
  [workstream-restart.test.ts](../../plugins/workstreams/src/tests/workstream-restart.test.ts),
  [plugin-session-inspect.test.ts](../../src/main/plugins/plugin-session-inspect.test.ts). **Fixture**:
  [liaison-launch.unit.test.ts](../../tests/e2e/recovery/liaison-launch.unit.test.ts).

### An owner's answer

| Lost                                                                                            | What happens                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host, before it accepts the answer                                                              | Nothing was accepted. The card stays open and either client can answer                                                                                                                                                                   |
| Host, after it accepts the answer and before Workstreams acknowledges it                        | The answer is delivered again under the same delivery id until Workstreams has saved and acknowledged it. A second answer is refused. **Fixture** and [recovery test](../../src/main/needs-you/sources/plugin-approval-recovery.test.ts) |
| Host, while a Pipeline gate is waiting                                                          | The next answer moves the run once                                                                                                                                                                                                       |
| Worker or host, after Pipelines saves the finished run and before it saves its cursor           | The answer is read again and the run doesn't move twice                                                                                                                                                                                  |
| Worker or host, after Pipelines moves to the next stage and before it saves its cursor          | The answer is read again and the run doesn't move twice                                                                                                                                                                                  |
| Worker or host, after Pipelines reads the answer and before it applies it                       | The next `job.tick` reads it again and moves the run once                                                                                                                                                                                |
| Worker, host or reply, after Workstreams files the question and before Pipelines saves the card | The answer moves the run once, with one question, even if the lease has expired by then                                                                                                                                                  |
| Saved cursor, now ahead of the Workstreams feed                                                 | Workstreams reads the feed again from the start, and replayed answers change nothing                                                                                                                                                     |
| Scope lease, expired before the answer                                                          | The answer moves the run once. The lease is renewed, so the next agent starts too, unless something else has leased the scope since. If a commit landed since the card, the run asks again instead                                       |
| Workstreams or Pipelines, removed and restored                                                  | Once Workstreams has saved the answer, it waits on the feed and is applied once                                                                                                                                                          |
| Host, with more than 50 other answers queued ahead, before Workstreams reads this one           | It is applied once. Each `job.tick` reads up to 100, so a long queue takes more than one                                                                                                                                                 |

An answer a plugin has not acknowledged has no time limit while the plugin stays approved. It is discarded when you disable or uninstall the plugin or remove the project from it, and when the question's options or floor change. Closing a Workstream applies the answers the host has already accepted first; if the host can't be read within 5 seconds, the close goes on and the question is asked again after a reopen. A plugin with 500 waiting can't ask a new question. A plugin without `ownerApprovals.acknowledge@1` confirms an answer by reading past it. **Test**: the recovery test above. After a downgrade the older release ignores the stored answer and asks again. **Read**.

#### One answer across clients

The desktop and a paired phone answer the same Needs you item. The first answer accepted wins, and the other
client is refused and told which one that was. An answer given in the Workstreams panel or through
`workstreams_decision_settle` first applies what the host has already accepted, so it gets `already_settled`
instead of overruling it. **Fixture**:
[shared-wait-route.unit.test.ts](../../tests/e2e/recovery/shared-wait-route.unit.test.ts).

That read is best effort. If the host can't be read within 5 seconds, the panel's answer settles the question,
and an answer the host accepts between the read and the save can still lose. In both cases Needs you still
shows its own answer. **Fixture** for the unreadable host, **Read** for the rest.

An accepted answer is `pending` on its item until Workstreams acknowledges it, which is at most about a
minute while the plugin runs and its queue is short. Desktop and phone say it is waiting to be picked up, and
the host tells connected clients when that changes. A plugin that only read past an answer leaves it
`unconfirmed`, which is not shown as a problem. No item, alert or client frame carries the answer's text, and
the avatar is told only which option you chose. A phone app older than this shows the
answered row for another 6 seconds when Workstreams picks the answer up.

#### Closing a workstream for a paired agent

When an agent on a paired device asks to close a workstream, you approve it in Needs you and the next
`job.tick` carries it out. The approval is saved with your answer, so a restart doesn't lose it.

| Lost                                                                  | What happens                                                                                                                                                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The agent's reply, after the question was asked                       | Asking again returns the same question                                                                                                                                                      |
| Host, after you approve and before the close starts                   | The next `job.tick` checks the checkouts again and closes the workstream once                                                                                                               |
| Worker or host, after a checkout was deleted and before it is saved   | The next `job.tick` reads the project list. A checkout that is gone counts as deleted, and one that is still there is checked and deleted. It closes once                                   |
| The project list or a checkout can't be read                          | Nothing more is deleted. It is tried 10 times. Then Needs you says that nothing was closed or, if the close had started, that it was only partly closed, and the workstream is left stopped |
| The time for one run, with agents to stop or checkouts to delete left | The next `job.tick` goes on with what is left. After 10 runs that got nothing done, it stops as above                                                                                       |

**Fixture**: [workstream-route.unit.test.ts](../../tests/e2e/recovery/workstream-route.unit.test.ts). **Tests**:
[workstream-close-requests.test.ts](../../plugins/workstreams/src/tests/workstream-close-requests.test.ts).

#### Who answers a question next

A question goes to you at once when the liaison is off, has no session or its session has ended, and always
for irreversible and scope-change questions. Otherwise the liaison is sent the question once and can settle
it by citing a standing rule or pass it to you. It has 3 minutes; the next `job.tick` after that moves the
question to Needs you, once. A question already sent to the liaison moves
on the next tick if you turn the liaison off. If its session ends after the question was sent, the question
moves when the 3 minutes are up. Nothing answers it for you, and an advisory question can still
be settled by an agent citing a standing rule. The same holds in a stopped workstream and after a closed one
is reopened, with one exception: after a partly failed close, its questions wait until the workstream is
restarted, reopened or closed and reopened.

An approval of yours that Pipelines refused, because a commit landed first, is replaced by a question only you
can answer. One given from a paired desktop is replaced by an ordinary question, so that desktop can answer it,
and a liaison that is on is asked first, unless the commit also changed the proof of a required stage; that
question is still only yours to answer.

A consultation is different: it waits for its domain owner, and only the plugin that asked passes it to you,
so nothing passes it on while that plugin is disabled. Reopening a closed workstream, or restarting one after
a partly failed close, withdraws its unanswered consultations. **Fixture**:
[shared-wait-route.unit.test.ts](../../tests/e2e/recovery/shared-wait-route.unit.test.ts).

A Pipeline run shows who answers its stage's question next, by when, and the decision ID, as of when the run
was loaded. After you answer in Needs you, it says the question was sent there until Workstreams reads the
answer, which can take about a minute. It is read-only: if Workstreams is older, not approved or slow, the line is left out and the run
loads and moves as before. **Fixture**: the same file.

### A Pipeline gate check or decision request

All rows are **Test**:
[pipeline-stale-completions.unit.test.ts](../../tests/e2e/pipeline-stale-completions.unit.test.ts). It runs
the engine and the Workstreams provider in one process, so the exit is simulated by the state it leaves. The
decision request rows also run against the packaged plugins in
[pipeline-answer-consumption.unit.test.ts](../../tests/e2e/recovery/pipeline-answer-consumption.unit.test.ts).

| Lost                                                   | What happens                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Plugin worker, during a gate check                     | The stage stays in `checking-gate` until the next advance, which reopens it and checks again, or asks you to wait if its agent is unconfirmed |
| The scope read after a check                           | The stage reopens and the caller gets the error                                                                                               |
| Reply to a decision request, or the request itself     | The next advance, or `job.tick`, sends the saved request again under the same operation id                                                    |
| Reply to a decision request the owner already answered | The answer is matched by correlation id and applied, with no second card                                                                      |

`job.tick` sends at most one saved request per running run, so a question reaches the owner without anyone
advancing the stage.

Reopening a decision removes its answer from the feed if Pipelines hasn't read it. An answer Pipelines has
already applied stays applied. Event text over the 4096 characters v1 allows is shortened on the feed, and
the Workstreams decision keeps all of it.

### Proof accepted before an input changed

**Tests**: [pipeline-proof-invalidation.unit.test.ts](../../tests/e2e/pipeline-proof-invalidation.unit.test.ts) and
[pipeline-proof-approvals.unit.test.ts](../../tests/e2e/pipeline-proof-approvals.unit.test.ts), in one process
with a simulated remote host.

| Changed                                                             | What happens                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A workspace, while another workspace of the same gate is checked    | Its result is discarded as `member_changed` and the stage can be checked again                                                                   |
| A commit after a `required` stage passed                            | The next required, last or Draft PR stage files one card naming what changed                                                                     |
| The same, on a check that fails or errors                           | The stored proof is marked, and a card asking to skip or retry says what changed                                                                 |
| A commit between an approval card and its answer                    | The approval isn't applied and covers nothing, and one new card says what changed, even after the scope lease expired                            |
| The same commit restored after Pipelines read another               | A machine result holds again. An owner's approval given before the change doesn't                                                                |
| A commit in a workspace the card's stage doesn't check              | Nothing. The approval applies                                                                                                                    |
| Uncommitted files approved, then committed                          | Nothing. An approval on an uncommitted tree isn't tied to a commit, unless the card answers for changed proof                                    |
| The process exits while replacing an approval                       | The new card is saved in the same write that settles the old answer, so `job.tick` sends it                                                      |
| The workspace holding the required proof leaves the workstream      | The next required, last or Draft PR stage asks the owner                                                                                         |
| Pull request head differs from the workspace                        | The Draft PR check errors and spends no attempt. It counts towards asking the owner once the pull request has stayed at that commit for a minute |
| A folder, uncommitted files, an unreadable or unsupported workspace | The proof is recorded `unavailable`, isn't shown as verified, and doesn't block                                                                  |
| A run saved before results recorded their inputs                    | Read as `unavailable`, so it doesn't block                                                                                                       |

Nothing is re-run and no agent starts. A change that's undone before Pipelines next reads the workspace
is never seen.

### The installed Issues to Pipeline to Workstreams path

[one-off-route.unit.test.ts](../../tests/e2e/recovery/one-off-route.unit.test.ts) counts runs separately from
sessions.

| Route                                            | Runs       | Sessions | Bound | What it reports                 |
| ------------------------------------------------ | ---------- | -------- | ----- | ------------------------------- |
| Issues one-off, local folder                     | 1          | 1        | 1     | `active`                        |
| Issues one-off, local folder, launch answer lost | 1          | 1        | 1     | `active`                        |
| Issues one-off, Git project                      | 0          | 0        | 0     | `reconciling`                   |
| Direct Workstream                                | 0          | 1        | 1     | One orchestrator                |
| Manual Workstream, each kind of owner            | 0          | 0        | 0     | No automated start, as intended |
| One-off for a paired host                        | 1, stopped | 0        | 0     | Refused with a reason           |

[one-off-binding.unit.test.ts](../../tests/e2e/recovery/one-off-binding.unit.test.ts) covers repeated starts,
changed input, a run that moves, stops or loses its grant while its agent starts, and which agent may hand a
stage over.
[one-off-stop.unit.test.ts](../../tests/e2e/recovery/one-off-stop.unit.test.ts) covers stopping a one-off: its
agent is stopped before its workspace is freed, a stop that fails keeps the workspace held until a later tick,
and an agent that started during the stop is stopped later.
A one-off's agent names the launch id from its brief in `stage_advance` and `stage_verdict`. That
shows which launch the call claims to come from. It doesn't prove who is calling, and runs saved by an earlier
release aren't checked. A verdict that names the author's launch is refused, and one that names the reviewer's
is recorded under that session.

### Reviewed start from an issue

**Start work** can start a Pipeline with the instructions the owner reviewed, through `runs.start` version 2.
[issue-pipeline-qualification.unit.test.ts](../../tests/e2e/recovery/issue-pipeline-qualification.unit.test.ts)
and [issue-pipeline-start.unit.test.ts](../../tests/e2e/recovery/issue-pipeline-start.unit.test.ts) run the
installed Issues, Pipelines and Workstreams workers. **Fixture**

| What happens                                                   | Result                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Folder, worktree or simulated remote owner, one approval stage | 1 run, 1 agent, 1 answer, 1 stage passed, approved and not verified; the issue is `in_progress` |
| The launch reply is lost                                       | The issue stays reserved and reads unconfirmed. No second agent; late evidence applies it       |
| Two clients answer one card, then a restart and a full replay  | One answer is accepted and the run doesn't move again                                           |
| The stage is sent back with a comment, on desktop or phone     | A new agent gets the owner's words                                                              |
| A review fails, with or without `check-then-fix` rounds        | An agent gets the findings, then a new reviewer checks it; the owner isn't asked                |
| Stop, then late launch evidence, answer or hand-over           | No stage passes and no new agent starts                                                         |
| Pipelines has no `runs.start` version 2, or Workstreams is off | The plan is refused before anything is saved                                                    |
| Two stages, gated by a command and an approval                 | One agent for each stage                                                                        |

The stages measured are gated by an approval, a command or a review. An approval or command stage takes one
agent; a review stage takes two, its author and then its reviewer, and a `check-then-fix` round starts with
the reviewer. The other gate and round kinds aren't qualified from the picker.

A folder can't run a command check, so its verdict reads as approved by you, not verified. Delivery is not
claimed: the issue isn't marked done and no pull request is recorded. One case is not clean after Stop: if the
launch reply was lost, the agent nobody can name stays open (see [Known gaps](#known-gaps)).

These results use counted agents, a simulated remote owner and a phone simulated at the protocol. Mixed
versions are made by changing manifests, not by running an older release, and an exit is a process exit, not
a power loss. [issue-pipeline-qualification.spec.ts](../../tests/e2e/issue-pipeline-qualification.spec.ts)
drives the built app with a stand-in Claude; its phone case starts the run with a tool, because only the
owning desktop can start from the picker.

To withdraw the route, remove both the `runs.start` version 2 entry in the Pipelines manifest and its
`provide.v2.runs.start` handler; removing only the entry stops the Pipelines worker at startup. The picker
then stops offering Pipeline, and `operations.get` still answers for runs already started. Other callers of
version 2 lose it too.

### Reusing the counters

FAB-123, FAB-126 and FAB-168 can use the same fixture. `countWork` returns runs created, launch
requests, sessions started, sessions bound to a run or a Workstream, and prompts delivered. Sessions are counted
by distinct id. `readAnswerCursor` returns how far Pipelines has read.

- `assertStartedWorkHasOneSession` rejects a start reported as `started` with no bound session.
- A run that moves to another stage makes no host call between saving the run and saving its cursor.
  `blockAnswerCursor` fails the second write, so an exit can be placed there.

## What the fixtures simulate

- **Host exit.** The plugin workers are killed for real. The host half drops its memory and reopens the same
  files inside the test process, so a torn write in the operating system isn't covered.
- **Agent runtime.** Launches and prompts are counted in memory, following the rules of the launch ledger. No
  provider or agent process starts.
- **New loop.** The loop service, its drafts and their checks are real. No window shows the dialog, and the agent
  terminal it opens is counted.
- **Remote owner.** A second host profile called as a paired device. The network between two hosts isn't
  simulated.
- **Plugin jobs and child work.** The scheduler, session owner and store are real. The path to the store's thread is redirected so it can
  run from source.
- **An older host.** The store test writes with a copy of the previous release's tables and insert. No older
  build runs.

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

- **An unconfirmed launch can stay unconfirmed.** The host's ledger keeps a result for about a day, and
  `plugin-sessions.json` keeps the last 5000 launches. Past either, the owner stops the run and checks the
  running agents. A stage with a handoff asks the owner after its fifth ask instead. **Read**.
- **Stopping a run whose launch is unanswered may leave an agent running** if the host exited after starting it,
  because nothing names that session and no host call says which session an earlier launch started. A run that
  stops or loses its grant while the host is still up closes it, and the host then forgets the launch, so the
  same request starts a new agent. **Read** for the first, **Fixture** for the second.
- **Deleting a worktree does not stop a one-off.** Nothing tells its Workstream, so the run stays running and
  keeps its claim until the owner stops it. Only a workspace detached from its scope ends the run as removed; it
  is then freed even if the agent can't be stopped, and Workstreams keeps asking the host once a tick. **Read**.
- **The direct Workstream scope has no request to stop one worker.** An agent that starts after its stage moved
  on is not bound. Its Workstream closes it when a one-off is stopped, or before a one-off's next agent, only if
  the launch was answered. Because of that a one-off stage can't be advanced while its launch is unanswered. A
  stage in an attached Workstream still can, and stopping its run leaves its agents running, since the
  Workstream owns them. **Read**.
- **An agent the owner gave up on may go on running** if the last ask for its start got no answer either. This can
  only happen on a stage with a handoff, and the owner's card says so. **Test**:
  [pipeline-handoff-launch-receipts.unit.test.ts](../../tests/e2e/pipeline-handoff-launch-receipts.unit.test.ts).
- **A finished run leaves its last agent open.** Only stopping a one-off, or detaching its workspace, stops its
  agents. **Fixture**: [one-off-stop.unit.test.ts](../../tests/e2e/recovery/one-off-stop.unit.test.ts).
- **A saved stop is dropped once a Workstream takes the agent on.** An agent that could not be stopped, and was
  then attached to a Workstream as a worker, stays open there. **Fixture**:
  [one-off-stop.unit.test.ts](../../tests/e2e/recovery/one-off-stop.unit.test.ts).
- **A Workstream whose host exits during startup** reads as active, with no session and no reason, until its owner
  restarts it. That restart can start a second session, as described above.
- **A panel answer can still overrule one accepted elsewhere**, in the two cases under
  [One answer across clients](#one-answer-across-clients).
- **An answer accepted just before its plugin is disabled or uninstalled is discarded**, and its item still
  reads as answered. **Read**.
- **A saved Issues workflow can't start a one-off for a Git project.** The plan carries no workspace.
- **A stage agent that crashes in an open chat is not noticed.** The host reads such a chat as idle, as it does one
  that finished its turn without handing over. The stage waits until someone closes the chat or stops the run. **Read**.
- **A grant change does not move a parked job.** Its signals are kept, but the plugin has to register the wait
  again from a job in the new scope. **Test**:
  [plugin-job-waits.test.ts](../../src/main/plugins/plugin-job-waits.test.ts).
- **A child that nobody can prove stopped holds its workspace until its plugin's data is deleted.** An example is
  a terminal that was closed before the app restarted, or a chat whose agent couldn't be proven to have
  stopped. No surface lets an owner confirm it. **Read**.
- **A child's workspace is only held while a plugin with `sessions.children@1` is on.** With every such plugin
  off, leases work as they did before. **Read**.
- **A grant change forgets job effect receipts.** They belong to one set of project grants, so under a
  changed set the same operation ID runs again, even if the earlier effect is unresolved, and the launch limit
  starts over. **Read**.
- **A plugin isn't told when a check wait closes without a wake.** It has to read `checks.status`, for example from
  a job due when the wait's budget ends. **Test**:
  [plugin-check-waits.test.ts](../../src/main/plugins/plugin-check-waits.test.ts).
- **A Heimdall brief that never left is not sent again at once.** The host saves the brief before sending it, so
  even a proven refusal waits out the stall threshold. The one re-wake then sends a new brief, and after that
  it is handed to you. **Read**.
- **A woken job that fails five times stays paused** with its signal kept, and no surface shows it.
- **After a host downgrade, a woken job can run without its wake.** The plugin has to read its own state again.
  **Read**.

## Unknowns

Nobody has shown these either way. Don't build on them.

- Structured chat: whether a queued card that is proven undelivered is delivered once through the whole path.
- Structured chat: what a real process kill leaves between the dispatch row and the provider write, for any agent but
  Pi Durable.
- Structured chat: what a headless server restart leaves in the middle of a dispatch.
- Providers: whether Claude, Codex, Pi, OpenCode, Grok or another ACP agent refuses a repeated message id.
- Providers: whether OpenCode and each ACP agent other than Grok resumes a conversation after a restart.
- Native Loops: whether an agent acted on a prompt whose send failed. The loop only knows the bytes may have arrived.
- Native Loops: what a kill between two steps of an iteration leaves, including an agent with no loop. Without a handoff policy, lost steering notes too.
- Remote owners: what a dropped connection between two real hosts leaves. The fixtures call a second host directly.
- All plugin stores: whether a power loss, rather than a process exit, keeps the last committed write.
