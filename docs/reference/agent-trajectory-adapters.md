# Agent trajectory adapters

An adapter turns what one agent recorded into the
[trajectory events](../readme/plugin-sdk.md#agent-trajectories) every reader understands.
`src/shared/agent-trajectory/` has the adapter for saved Codex and Claude chats, and a conformance
check for any adapter. Observe collects ordinary chats through it
(`src/main/trace-observation/observed-journal-traces.ts`). It stores nothing and changes no chat.
[Pi-Bolt](#pi-bolt) has an adapter of its own.

## Read a journal

Run it on the host that owns the chat, with the rows the host holds. Rows sent to clients can be
shortened, and the adapter skips those it can't trust.

```ts
const first = readJournalTrajectory({
  scope: { project, host, session, run },
  epoch: snapshot.cursor.epoch,
  items: snapshot.items,
  history: { from: 'start', agent: 'codex' }
})
```

- Pass rows in journal order. Pass `first.lineage` as `{ from: 'lineage', lineage }` with the rows that
  changed since. Reading a row twice is harmless. Keep the lineage on the host.
- To report only some rows, such as those written since consent, place every row with
  `readJournalLineage` first, then read the chosen rows with its lineage.
- If `next` isn't null, call again with `items.slice(next)` and the new lineage.
- After `history_replaced`, read the whole journal from the start. A rewind, an undo or an import does
  that, sometimes within one epoch.
- Keep `scope` the same for a session. Another value makes new events.
- `gaps` says what was left out and how often. An empty list doesn't prove the trace is whole.

The journal doesn't record some facts. The caller must supply them:

| Input           | Without it                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------ |
| `rewinds`       | Work after a rewind stays in the earlier attempt, and late changes to kept rows are lost   |
| `fork`          | Nothing from a forked chat is reported, because its copied rows aren't marked              |
| `coveredAgents` | A chat a Pi stream already reports would be counted twice, if its agent is one listed here |
| `removed`       | A switch or `/clear` whose row was deleted still ends an attempt                           |

Take a rewind's `after` and a fork's `copiedThrough` from the last row of the history the host just
wrote. For a rewind, that includes the `switch` row it can end with. List an undone rewind and its undo
as two entries. Give each entry an ID that is never used again. An import isn't a rewind. If the last
rewind's row isn't there, everything is withheld as `rewind_boundary_unknown`.

## Attempts

A switch to another agent starts an attempt whose launch is a `fork`. `/clear` and a rewind start one
with a `reset`. A switch back that resumed the agent's own session returns to its earlier attempt. A
child agent has one attempt, however often it runs, and one `child` node for each run.

The host uses a switch row's key again after a rewind drops it, so a switch's attempt also depends on
its segment ID. A chat rewound into rows copied from its parent starts from that parent.

If the new agent can't start, the host turns the switch row into an error row, and the chat stays in
its earlier attempt. An earlier read can already have reported the other attempt's launch.

When the rows don't prove an attempt, they are withheld as `history_unknown`. An invented attempt would
conflict with a later, complete read.

## Ids

An id is a digest of the session, the journal row's key and the fact. Order, time, content, epoch
and attempt never take part, except that a launch is named by its attempt. A revised row sends the same id with a higher revision.

Some parts of the usual scheme don't exist in these journals:

| Part                 | Codex                                                         | Claude                                               |
| -------------------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| Call id              | Renumbered on resume, so the row key is used                  | In the row key                                       |
| Inference id         | Not recorded, and no usage is reported                        | Not recorded: one id per turn, for its last response |
| Attempt in the id    | Only in `scope`, because a row's child can be corrected later | The same                                             |
| `source.sequence`    | Unknown: rows are numbered, events aren't                     | The same                                             |
| Restart of the agent | No row, so it isn't reported                                  | The same                                             |

File paths become digests within the project. A digest hides a path but can be checked against a guess,
so treat events as project data.

## What is reported

`JOURNAL_COVERAGE` lists each signal per agent and journal version as `supported`, `partial` or
`unknown`, with a reason. A test compares it with what the adapter does. Before you compare two
agents, drop every signal that is `unknown` for either one. In particular:

- A finished call isn't a passed check. The Tests card is read from output text, so it is no `check`.
- Failed calls aren't like for like. Codex proves a failed command only with an exit code above 0, so
  one that was declined or cut off is unknown. Failed patches and helper calls are unknown too. Claude
  marks a declined or stopped call as an error, and so does Codex for an MCP call, so those count as
  failures.
- An imported transcript keeps no results, so its calls have an unknown outcome. Calls inside a longer
  message are only counted, as `embedded_call`.
- Retry notices don't name a request, and calls never name the call they repeat. No retry is linked.
- In a Git repository, an edit is a difference between two workspace snapshots. Someone else can have
  made it. In a plain folder it comes from the edit tools, which don't say whether the file was new. Its
  kind of change is then unknown. Files that commands changed there aren't reported, so a turn without
  edits can still have changed files.
- Claude's usage is one response's input, not the turn's total. A context report soon replaces it in the
  journal, so a chat read later usually has none. Neither agent reports a request's model or its cost.
- A Claude turn that ended without a result has no verdict.

## Add an adapter

Act out each story in `CONFORMANCE_SCENARIOS` with your agent. Then pass what your adapter returned:

```ts
const findings = await checkAdapterConformance({
  scenario,
  reads: [eventsBeforeReconnect, eventsAfterReconnect],
  unsupported: ['cost'],
  privateText: [prompt, folder, secret]
})
```

Each finding is `match`, `mismatch` or `unknown`. `unknown` is a signal you listed as unsupported. If
you list one and report it anyway, that is a `mismatch`. The check also delivers the reads again and
backwards, and looks for the private text. It knows no provider.

If your agent edits files or starts child agents through tool calls, as Claude does, pass
`alsoCalls: ['edit', 'child-outcome']` so those calls are expected too.

`journalConformanceReads` has the same stories as Codex and Claude journal rows.

## Pi-Bolt

The `trajectory` module of the Pi-Bolt extension
[reports while the chat runs](../readme/plugin-sdk.md#capture-from-pi-bolt).
`config/scripts/pi-bolt-probe/run-trajectory-conformance.mjs` acts out the stories with each supported
build and a stand-in model, and checks what the host's consumer received. CI runs it in
`pi-bolt-compatibility.yml`. `trajectory-signals.mjs`, in the same folder, lists each signal per build
like `JOURNAL_COVERAGE`. Three parts of it have different proof:

- **Claimed or `unknown`:** the conformance run fails unless the build claimed exactly the signals listed
  as `supported` or `partial`.
- **`supported` or `partial`:** `run-trajectory-checks.mjs` fails unless the partial signals are those
  whose field the build left unknown at least once. `child-outcome` is the exception. A trace can't
  show a child it never noticed, so its `partial` is written by hand.
- **Reasons:** written by hand. No check reads them.

What else to know when you read a Pi trace:

- Pi's edit and child are tool calls too, so its `success` story has four calls where the suite expects
  two. The script accepts that one difference and no other.
- A call that was stopped while it ran is an `interruption`. One that never began is a `cancellation`.
- Pi estimates a cost from the model's price. Without a price the cost is unknown.
