# Quirky Code Intelligence Plugin (`quirky.code-intelligence`)

First-party API 2 plugin that indexes the TypeScript and JavaScript of a workspace. It is an
experiment and stays off until the owner approves it and grants a project. It needs no model, graph
database or language service.

The index runs on the host that owns the files. A paired desktop or phone runs the tools and the
[System Explorer](#system-explorer) there and receives names and positions. It gets source text
only when it asks `compare_behavior` for `quotes`, or for the few lines around one citation in the
panel, and only of a project that the device was granted.

## What it reads

Source comes only from [`sourceSnapshots@1`](../../docs/readme/plugin-sdk.md#source-snapshots). The
parser (`@babel/parser`) ships inside the release. `tsconfig*.json`, `jsconfig*.json` and
`package.json` are read as data. No project script, language plugin, compiler hook or `node_modules`
folder is ever loaded or run.

For each `.ts`, `.tsx`, `.js` and `.jsx` file (and the `.m` and `.c` variants) it records:

- declarations with a name that is unique in the file, a range, a digest and a digest of the signature,
  which leaves out comments and layout. The signature of a class names the members that a subclass or
  a stand-in has to have
- imports, exports and re-exports
- calls, `new`, JSX components and tagged templates, with callbacks and values passed by name
- tests from Vitest, Jest, Playwright, Mocha, Bun and Node, and lookalikes marked `certain: false`
- guards, the branches they open, and `try`, `catch` and `finally` regions
- returns, throws, writes to outer state, deletes, `await` and `yield`
- what conditions compare, in which direction, and the numbers that constants and arguments hold
- which calls nobody uses the result of, what handles a rejected promise, `break` and `continue`
- the name of an argument that looks like a key for repeated requests, such as `operationId`
- a digest of every function and statement without comments, layout and types
- handoffs: calls that send to, or register with, another process, a listener or a plugin

From each `quirky-plugin.json` it reads what the plugin declares: tools, commands, jobs, provided
operations, requests and the handlers of live resources, with their versions and consumers.

## Targets

Names are followed through imports, aliases, re-exports, base classes and members of objects and
classes. [`module-links.ts`](./src/resolution/module-links.ts) defines the result:

| `to`                    | Meaning                                                                |
| ----------------------- | ---------------------------------------------------------------------- |
| `symbol`                | One declaration. `certainty` is `exact`, `overridable` or `reassigned` |
| `module`, `file`        | A whole module, or a file this index doesn't parse                     |
| `external`, `global`    | A package, a file outside the indexed folder, or a global              |
| `ambiguous`             | Several candidates, and whether the list is complete                   |
| `dynamic`, `unresolved` | Only running the code can tell, or the index has no such name          |

A target that names a `variable` names the variable, not the function it holds.

Every generation says `semantics: "syntax"`, because types are never used. `languageNavigation@1`
answers for one position in the working tree, not for a whole snapshot, so the index doesn't ask it.
The field is part of the generation's identity, so an index with semantic results can't be mistaken
for this one later.

## Handoffs

A call graph ends where code hands work to another process. A resolver joins the two sides by the
name both of them use. [`handoff-recorder.ts`](./src/extraction/handoff-recorder.ts) says which calls
count, and [`flow-contract.ts`](./src/flow/flow-contract.ts) holds the version of each resolver.

| Resolver             | Joins                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| `electron-ipc`       | `ipcRenderer.invoke` with `ipcMain.handle`, and `send` in both directions |
| `preload-bridge`     | `window.api.x.y()` with what `contextBridge.exposeInMainWorld` hands out  |
| `runtime-rpc`        | Runtime clients on every surface with `defineMethod`                      |
| `events`             | `emit` with the listeners on the same emitter                             |
| `quirky-plugin-api2` | Commands, jobs, requests and exports, checked against both manifests      |
| `symbol-links`       | Calls and values passed by name inside one process                        |

A name can be a literal, a constant or a template with fixed parts. A function that only passes a
name on, such as `send(name)`, counts once for each literal its callers in the same file give it.
A constant, or a member of a table of constants, also matches a literal with the same text. The
index holds a digest of that text, not the text itself. A name nobody can read is `dynamic`, never a
guess, and a sender with such a name isn't listed among the callers of a channel or method.

## Generations

An index is one immutable generation. Its ID covers the host, project, workspace, tree, commits,
every path and content digest, unsaved buffer versions, coverage, settings, extractor version and
schema version. The next generation replaces it in a single transaction.

Files are stored as shards in two layers:

1. **Facts** depend on the text and language only. A renamed or copied file isn't parsed again.
2. **Links** depend on the file's facts, where its imports lead, and the _contract_ of each module
   they were resolved through. A contract holds only what importers can reach, without positions.
   An edit inside a private function therefore reaches no other file, and a changed signature
   reaches everything that used it.

Because shards are keyed by everything they depend on, a refreshed index equals one built from
nothing. `contentDigest` makes that easy to check.

A refresh ends without publishing when it is cancelled, a file changes while it runs, a grant ends,
the quota is full, or a later refresh finished first. The last generation then stays, and
`index_status` calls it `outdated`. Damaged shards are noticed by their digest and rebuilt. Until
then, the generations that used them are unavailable.

An index of a tree the host pinned (`tree: "pinned"`) is one side of a comparison. A pinned tree never
changes, so its index is reused as it is until the analyzer changes. With `requireCurrent`, a question about
one only asks whether the host still knows the tree, not whether the workspace is the same. A workspace
keeps the 8 used last, and the explorer's list leaves them out.

## Where it is stored

`code-intelligence.db` in the plugin's profile directory on the owning host. It holds names, relative
paths, import specifiers, ranges, numbers and digests. For a condition or a call on a local value it
also holds how that value is written, such as `plugin.status`. It never holds statements, strings from
conditions or test titles: those are digests. A digest of a short, common word can be guessed. The only
string literals it holds are names of contracts, such as `plugins:list`, taken from the calls and
manifests above. Of a constant with the shape of such a name it holds a digest. A
string with a space or a URL is never kept.

It also holds up to 500 [contexts](#opening-it-from-a-turn-a-review-or-a-range) with the ID and label that
the host gave each one, and the workspace each is about.

The host's `records` contract isn't used. It partitions data by the plugin's whole set of granted
projects and can't delete.

The quota is 100 MiB. When it is full, the least recently used index of another view or workspace is
removed first. Data of a project or workspace that is no longer granted is removed by the next tool
call or the hourly sweep. The same goes for a workspace that moved to another project. A database file that
is damaged when the plugin starts is replaced by an empty one. If the owner withdraws the _last_ project, the host stops the plugin, so the
file stays until a project is granted again or the plugin's data is deleted.

Spans of test runs are in a file of their own, `code-observations.db`, with their own approval and
retention. See [recorded spans](#recorded-spans).

Links to approved requirements are in `code-mappings.db`, because the index can be thrown away and what a
person decided can't. See [requirements and code](#requirements-and-code).

## Tools

The caller needs access to the project. Use `quirky plugin tools quirky.code-intelligence`.

| Tool                     | Input                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| `refresh_index`          | `operationId`, `workspaceId`, `tree?`, `base?`, `within?`, `overlays?`                               |
| `index_status`           | the same without `operationId`                                                                       |
| `cancel_refresh`         | `operationId`                                                                                        |
| `list_modules`           | `generationId`, `cursor?`, `limit?`                                                                  |
| `read_module`            | `generationId`, `path`, `section`, `cursor?`                                                         |
| `trace_flow`             | `index`, `start`, `depth?`, `nodes?`, `requireCurrent?`, `cursor?`                                   |
| `change_impact`          | the same and `relatedTests?`                                                                         |
| `compare_behavior`       | `before`, `after`, `paths?`, `depth?`, `changes?`, `quotes?`, `requireCurrent?`, `cursor?`           |
| `cited_summary`          | `question`, `maxBytes?`, `requestId?`, `cancel?`                                                     |
| `analyze_failure`        | `index`, `start`, `target`, `fault`, `depth?`, `steps?`, `requireCurrent?`, `cursor?`                |
| `suggest_checks`         | `index`, `start`, `target`, `fault`, `results?`, `depth?`, `requireCurrent?`                         |
| `request_observations`   | `binding`, `pipelineAttempt?`, `keepDays?`                                                           |
| `import_observations`    | `approvalId`, `export`                                                                               |
| `observation_status`     | `approvalId?`                                                                                        |
| `read_observations`      | `approvalId`, `ids?`, `limit?`, `cursor?`                                                            |
| `match_observations`     | `approvalId`, `index`, `start`, `files?`, `trace?`, `depth?`, `nodes?`, `requireCurrent?`, `cursor?` |
| `stop_observations`      | `approvalId`                                                                                         |
| `erase_observations`     | `approvalId`, or `all`                                                                               |
| `list_scenarios`         | `workspaceId`, `path`, `cursor?`                                                                     |
| `trace_requirements`     | `workspaceId`, `generationId?`, `of?`, `cursor?`                                                     |
| `propose_mapping`        | an obligation, `targets`, `rationale`, `confidence`, `replaces?`, `expects?`                         |
| `find_verification_gaps` | `workspaceId`, `generationId?`, `of?`, `before?`, `paths?`, `requireCurrent?`, `show?`, `cursor?`    |
| `find_behavior_drift`    | `workspaceId`, `generationId?`, `before?`, `of?`, `requireCurrent?`, `runsOnly?`                     |

The Avatar and Pi-Bolt chats can use the first seven in a project you granted. `refresh_index` and
`cancel_refresh` change only the index, never the workspace, and count as actions that change something.
The other five are declared reads. 1.1.0 added this, so approve the plugin again after the update.

A refresh works for up to about 15 seconds per call. While it answers `building`, call it again with
the same input. Later calls and later refreshes reuse finished files.

`coverage` counts what was left out and how calls were resolved. `complete` is false when a file
couldn't be captured, had syntax errors or couldn't be parsed, or when a settings file couldn't be read.

### Following a capability

`trace_flow` goes from a start to what it leads to, with its nearest callers. `change_impact` goes
the other way, to every caller, sender, importer and test. `index` is a `generationId`, or a
`workspaceId` with the view it was indexed with. A view names a `base` exactly when its `tree` is
`base`, and anything else is an `invalid_argument`. `start` is a file and a symbol, or a contract:

```json
{
  "index": { "workspaceId": "worktree:…" },
  "start": {
    "transport": "plugin-request",
    "provider": "quirky.workstreams",
    "name": "scope.startWorker",
    "version": 1,
    "consumer": "quirky.pipelines"
  }
}
```

Each step has an ID, the step before it, its branches, its effects and citations with a file digest
and a range. IDs depend on the generation and the claim, so every client gets the same ones.
`status` tells how sure a step is, from `resolved` to `unresolved`, and `reason` says why. `kind`
tells a `call` from `may_dispatch`, `callback` and `queued`. No step says that code ran.

With `relatedTests: true` (since 1.1.0), `change_impact` also names tests of files that only import
what you asked about, such as one that implements a changed interface. The walk stops at such a file,
since the index doesn't know which of its functions use the name, so these are always `candidate`.
Without the flag the answer has no such field. An ambiguous caller lists its other targets in
`candidates`.

`evidence` keeps three facts apart: whether a manifest declares the operation, whether code registers
a handler, and whether code outside tests sends to it. A test that calls the function behind a
handler changes none of them.

| `status`      | Meaning                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `ok`          | Nothing the index knows was left out                                                                     |
| `partial`     | `limits` and `omitted` say what was left out                                                             |
| `empty`       | The index was read and has nothing, or not the start                                                     |
| `stale`       | With `requireCurrent`, the workspace changed. Or the cursor is of another question, generation or answer |
| `unavailable` | There is no such index, or the question was cancelled                                                    |

One answer has up to 400 steps and 12 levels, reads up to 16 MiB of compressed index and takes up to
8 seconds. A page holds about 40 KiB. Nothing is cached between questions, and each one checks the
grant before it reads and before it answers.

`ownership` is always `unavailable`, because Quirky has no service that records who owns code.

### Comparing two sources

`compare_behavior` says what an edit may change in how code behaves. `before` and `after` each name an
index, by `generationId` or by view, and both keep their own source, extractor version and digest in
the answer. To get a baseline:

- in Git, refresh with `tree: "base"` and a commit. The index holds the merge base of that commit and `HEAD`
- in a folder, which has no commits, refresh with the earlier texts of its files as `overlays`, up to
  16 of them, or index another folder of the project

A baseline that isn't there gives `unavailable` with a gap that names its side. No other index, commit
or working tree is ever used in its place. The same goes for indexes of another extractor version and
for two indexes with a different `within`.

Files with the same digest are skipped, unless a constant or an import they use changed. Functions are
matched by name, then by equal code, then by similar steps. When a function was split or several could
be its counterpart, the answer says `match_ambiguous`, lists the candidates and pairs none of them.
Matched functions are compared step by step. [`behavior-contract.ts`](./src/behavior/behavior-contract.ts)
defines the changes:

| `kind`                                          | What the sources show                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `retry_*`                                       | A timer or a loop that tries again got another limit, delay or condition |
| `guard_inverted`, `guard_*`, `limit_changed`    | Steps depend on another condition, also through an early exit            |
| `catch_removed`, `catch_added`                  | Steps lost or got a handler for what they throw                          |
| `wait_changed`, `order_changed`                 | A promise is waited for in another way, or steps run in another order    |
| `call_*`, `write_*`, `exit_*`, `target_changed` | A step came, went, gives something else or reaches other code            |
| `function_*`, `step_moved`, `match_ambiguous`   | A function or a step came, went, moved or can't be matched for sure      |
| `code_changed`                                  | The code differs here and the analyzer can't say what that does          |

Three kinds of statements stay apart:

- `before`, `after` and `outcomes` are read from the source. Each has citations with a side, a file
  digest and a range.
- `inferred` is what could follow, such as `sustained_polling`. It always says `conditional` and lists
  its assumptions.
- `checkOutcomes` is always `unavailable`. The plugin runs nothing and gets no results. `tests` lists
  related tests, not results.

`equivalence` is always `not_established`. `empty` means that both indexes were compared in full and
nothing was found, not that the two behave the same. `gaps`, `limits`, `omitted` and each change's
`unknowns` say what wasn't seen: a file one index didn't capture is a gap and never a removed file.
Changed test files, plugin manifests and other languages aren't compared, and the answer counts or
names them. The delay of a retry is only followed inside one file, and a limit that is compared with a
parameter is marked `limit_source_unproven`. The way from a timer back to the function that set it is
followed for up to 6 calls and 80 functions, and not through another timer. `limits` says when that
wasn't enough.

Changes are sorted by `materiality`, with retries, failures, inverted guards and writes first. A change
ID covers the comparer and extractor version, the claim and the cited files, not the index. Equal
files therefore give equal IDs in any workspace, and pages, retries and clients agree. An answer has up
to 200 changes and shares the time and size limits above.

`quotes` adds up to 240 characters for each citation. The plugin reads them from the pinned source under
today's grant and only when the file still has the digest of the index. When it can't, for example
because the base commit was pruned or the baseline was an unsaved buffer, the change stays and a gap
says why there is no quote. Without `quotes` an answer holds no source text.

### When a step fails

`analyze_failure` says what could stop, go on or recover when one step of a flow fails. It reads an index
that already exists and runs nothing: no process is interrupted and no request is sent or changed.

```json
{
  "index": { "workspaceId": "worktree:…" },
  "start": { "path": "src/checkout.ts", "symbol": "checkout" },
  "target": { "path": "src/payments.ts", "symbol": "charge" },
  "fault": "timeout"
}
```

`target` is a function, a contract, or one call by its `path` and `range` as the other tools cite it.
With `contentDigest` too, a file that changed gives `stale` instead of another call. `fault` is
`rejection`, `timeout`, `unavailable` or `lost_acknowledgement`.

The failure is followed from the call outward. Each function it passes through is a frame, and the first
frame of a flow is the first boundary it reaches. Each step of a frame gets one category:

| `category`    | Meaning                                                                             |
| ------------- | ----------------------------------------------------------------------------------- |
| `stopped`     | Doesn't run in the attempt that fails. It waits for the step and nothing catches it |
| `unreachable` | Doesn't run in that attempt, because a handler returns, throws or jumps before it   |
| `recovered`   | Runs as an explicit fallback, or after one                                          |
| `independent` | Runs either way, as far as the functions in this answer go                          |
| `affected`    | Can run or not, or run with another value. `reason` says why                        |
| `unknown`     | The source doesn't say                                                              |

`basis` cites what decided the category, such as the failed call, the handler or its `return`. The first
four categories need a complete path. A call whose target isn't certain, a branch in a handler or a join
that can settle otherwise gives `affected` or `unknown`. `conditions` and `assumptions` hold what else
has to be true.

What the answer never claims:

- **That remote work didn't happen.** `remote` is `uncertain` for every fault except `rejection`, also
  when the host was disconnected. In the terms of an effect receipt that is `uncertain`, not `applied` and
  not failed. `reported_failed` means that the step said no, and it can still be half done. Only the owner
  of the operation settles it, by the rules in
  [recovery guarantees](../../docs/reference/recovery-guarantees.md), so `replay` is always `owner_decides`.
- **That a repeat is safe.** `duplicate_dispatch` marks a retry that asks again for work that may be
  done. `repeatKey` and `key_passed` say that an argument is _named_ like a key, for example
  `operationId`. Whether the target checks it, or the caller makes a new one each time, isn't known.
  `none_found` doesn't mean that there is no key: one inside a spread or a variable isn't seen.
- **That an effect was undone.** `may_compensate` goes by names, such as `releaseStock` after
  `reserveStock`.

`retries` keeps two limits apart. `attempts` is how often something runs again, and `delay` is how long
each pause is. A capped delay with `no_cap_found` for attempts goes on for as long as the step fails, and
is listed as `no_retry_cap_found`. A retry isn't unrolled: it is one entry, whatever its limit. `handler`
means that a fallback calls the same target again, perhaps with other arguments.

Methods on values the index can't place count as effects unless they are named like a read (`get`, `has`,
`is`). `effect_before_failure` and `repeated` can therefore mark a call that has none.

`limits`, `omitted` and `unknowns` say what wasn't followed, such as a call that could lead anywhere, a
function without known callers or a promise kept in a variable. An answer covers up to 8 places where the
step fails, 24 frames, 400 steps and 3 levels of calls below a step. It searches up to 600 functions,
follows a retry as far as `compare_behavior` does and shares the time and size limits above. Equal
questions about one index give equal answers and IDs.

### Checks for a failure

`suggest_checks` takes the same question and says what a test of that failure could assert. It reads the
index and starts nothing: a proposal names no command, and only you decide who writes or runs a check.

| `kind`               | Suggested when                                                                    |
| -------------------- | --------------------------------------------------------------------------------- |
| `single_launch`      | The request may have been carried out. Assert one launch, and ask its owner first |
| `persistent_failure` | The code tries again. Assert where the attempts and the pauses end                |
| `later_success`      | The code tries again. Assert that a later answer is used and the error is gone    |
| `timer_cleanup`      | A timer starts the next attempt, or the handler cancels one                       |
| `state_preserved`    | Something changes. Assert that approvals and earlier choices stay                 |
| `failure_contained`  | The code doesn't try again. Assert the fallback, or that the caller hears of it   |

Each proposal has the state it starts from (`initial`), the call that fails (`fault`), what to `expect`
and to `forbid`, the `retry` with its limits, the `cleanup` and its `citations`. `basis` is always
`hypothesis`, because everything is read from the source and nobody approved it. A limit the source doesn't
have is left for you to decide.

An `id` comes from the function, the call and the kind, and from no index. The same failure therefore has
the same proposals after a refresh or a restart, and `lost_acknowledgement` and `timeout` share
`single_launch`, since both leave the same doubt.

For Quirky's own launches, the [exit-point matrix](../../docs/reference/recovery-guarantees.md#exit-point-matrix)
has worked cases. Its columns "After the side effect" and "Before acknowledgement" are a `lost_acknowledgement`,
and "Before intent" is an `unavailable`. The tool doesn't read that matrix.

`coverage` says what is known about tests:

- `uncovered` means that no test in the index leads to this code. `unknown` means that the search was cut
  short. `related_tests` lists tests that do lead there, which doesn't prove that they cover the failure.
- `evidence` is `stale` when everything recorded is about another version, so the test has to run again.
  That is not the same as having no test. Pass what an engine recorded as `results`, each with the `path` of
  its test and a [`CheckResult`](../../docs/readme/plugin-sdk.md). It is compared with the commit and the
  test file in the index. What only the engine knows, such as its environment, is taken as recorded. A
  result that can't be read gives `unknown`, and the proposals stay.
- `runs` lists [recorded runs](#recorded-spans) of the workspace and whether they are of this build.

When a `base` index of the same workspace exists, `changed` lists what
[`compare_behavior`](#comparing-two-sources) finds in these functions. It holds the 8 most material changes,
`omitted` counts the others, and `partial` is true when the comparison was cut short.

The answer names no approved scenario, because an approval or a link can change while the index stays the
same. To see what the owner approved for the code of a check, pass the `path` and `range` of its citations to
[`trace_requirements`](#requirements-and-code) as `citations`. A scenario on a confirmed link was approved for
that code. It doesn't ask for the check, and the check is still a hypothesis.

### Recorded spans

Everything above is read from source. To compare it with what a program did, import the spans of one
controlled test run. Nothing is recorded for you: the plugin adds no instrumentation, listens on no
port and collects nothing by itself. Your test writes a file, and you choose it.

1. `request_observations` names one run in its `binding`: `workspaceId`, `source`, `environment`, `run`,
   `build` and, for a run of a workstream member, `member`. `build` is `{ "kind": "commit", "digest" }`, or
   `{ "kind": "manifest", "digest" }` for a folder or a checkout with changes. The host and project are
   those of the call. Only the owner can approve it, under Needs you.
2. `import_observations` takes the export as `{ "text" }`, for a CI artifact you downloaded, or as
   `{ "relativePath", "contentDigest"? }`, for a file of that workspace. A file that Git ignores isn't in a
   source snapshot, so pass its text. A command line or a paired device may carry less than 1 MiB. Before the approval, neither is read.
3. `observation_status` counts what arrived and what is missing, and `read_observations` pages the spans.

The export is OTLP/JSON, `{ "resourceSpans": [...] }`, of at most 1 MiB and 32 levels. Archives,
protobuf and other encodings are refused, and URLs are never followed. Of a resource only this is read:

| Resource attribute                                                                    | Meaning                                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `service.name`, `deployment.environment.name`, `quirky.run.id`, `quirky.build.digest` | Must equal the approved `source`, `environment`, `run` and `build.digest` |
| `quirky.member.key`                                                                   | Must equal `member`, or be absent when there is none                      |
| `quirky.observation.version`                                                          | `1`                                                                       |
| `service.instance.id`                                                                 | Optional. Separates programs that each count `quirky.sequence`            |
| `quirky.sampling.ratio`                                                               | Optional. Above 0, up to 1                                                |
| `quirky.coverage.expected`                                                            | Optional. Spans this program made before sampling                         |
| `quirky.steps.digest`                                                                 | Optional. SHA-256 of the step manifest that defines `quirky.step.id`      |

And of a span: `traceId`, `spanId`, `parentSpanId`, the IDs of `links`, the difference between its start and
end, `status.code`, whether attributes or links were dropped, and these attributes, all optional:

| Span attribute                               | Meaning                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quirky.operation.id`, `quirky.step.id`      | An identifier by the rule of [agent trajectories](../../docs/readme/plugin-sdk.md#agent-trajectories): up to 128 characters, no spaces or slashes |
| `quirky.source.digest`                       | SHA-256 of the source file, as citations give it                                                                                                  |
| `quirky.source.symbol`                       | A symbol in that file                                                                                                                             |
| `quirky.source.line`, `quirky.source.column` | A position in that file, together. Lines start at 1 and columns at 0                                                                              |
| `quirky.source.map`                          | SHA-256 of the source map of that file, when a build made it. Needs a position                                                                    |
| `quirky.sequence`                            | 1, 2, 3 and so on for each program instance, counted when a span starts and before sampling                                                       |

Everything else, such as span names, messages, events, stack traces and headers, is dropped before anything is
stored. `omitted` counts the attributes, events and messages among it. An attribute from the tables with a value that doesn't fit rejects its
span. What the program chose, such as an operation ID, is stored as a digest for this project, so a secret in
the wrong place isn't kept as text. Whoever can guess a short value can confirm it from its digest.

To find a name you know in the spans, take the first 32 hex digits of the SHA-256 of the JSON
`["operation","local","<project key>","<operation ID>"]`. Use `step`, `file`, `symbol`, `step_manifest` or `source_map` for
the others.

A link says that its span follows another one, such as the attempt it repeats. Don't link to a span that
started later.

A receipt has `accepted`, `duplicate`, `skipped` (another version), `rejected`, `conflicts` (the first content
stays), `dropped` (past a limit), `foreign` (another run or none, of which only this count stays) and
`omitted`. `partial` means that at least one span wasn't taken. The same export, or the same spans in another
order, changes no count of spans, gaps or refusals.

Gaps stay visible. `missing_parent` and `missing_link` mark a span that points to one that isn't here,
`missing` lists the first 10 holes in a sequence with the rest counted in `omittedMissing`, and `{ "unknown": ... }` says why a value is absent. Spans are listed by
ID, never by time. **A missing span doesn't show that code didn't run.** Spans change no check, no answer of
the tools above and nothing in the program. Only [`find_behavior_drift`](#where-runs-disagree) holds them against
what was approved.

A project has up to 32 approvals and 20,000 spans, and an approval up to 64 exports. One import runs at a time
in a project; a second gets `busy` and nothing is queued.

- **Stop** ends importing at once, also for an import under way. Spans stay readable until they expire.
- **Erase** deletes them. Every read is refused from then on. A review can keep a sentence about a run for at most
  2 minutes. It asks whether the run is still there before it shows that sentence. Nothing else holds a copy.
  `deletion` is `pending` while another reader keeps the old bytes in the database's log, and the next
  call or sweep tries again.
- **Expiry** erases after `keepDays`, 7 unless the owner approved another number up to 30.
- When a project or workspace is no longer granted, its spans are removed by the next call or sweep, also when
  this happened while the plugin was off. As with the index, withdrawing the _last_ project stops the plugin,
  so the file stays until a project is granted again or the plugin's data is deleted.

`request_observations` also takes a `pipelineAttempt` with a `runId`, `stageId` and `attempt`. It is a cross-reference
that the caller declares: Pipelines isn't asked, the owner's question doesn't show it, and neither its records nor
its exports change. The first one stays.

An approval covers one run once. After it was erased, the owner is asked again. A standalone `quirkyd` host has
no Needs you and answers `owner_unavailable`, so nothing can be imported there. On `quirky serve`, answer on a paired device. Pi-Bolt, TrajectDB and
OpenTelemetry collectors aren't needed.

Agent trajectories are something else: they say what an agent did, with an approval and a retention of their
own. Both use the same rule for identifiers, the same words for gaps and receipts and the basis `imported`.

### Observed paths

`match_observations` puts the spans of one approved run beside the steps of `trace_flow`. It takes the
`approvalId`, an `index`, the `start` of a flow, up to 4 `files` and, to look at one trace, its digest in `trace`.
Nothing of the answer is kept.

**The index has to be of the build the run recorded.** For a commit, index `head` or `base` at that commit; for a
manifest, a tree with that digest. An index of `base` holds the merge base of the commit you name and `HEAD`, so
only a commit that `HEAD` contains is indexed itself. An index of a working or pinned tree doesn't prove a commit
and is refused with `build_not_proven`, another build with `build_mismatch` and another workspace with
`another_workspace`. `workspace` is `current` only when you ask with `requireCurrent` and the tree is still the
same. `not_checked` and `base_commit` are history.

`files` holds step manifests and source maps, as text or as files of the workspace. One is used only when the
run recorded its SHA-256, so nobody can pass another one later. A step manifest is JSON:

```json
{ "version": 1, "steps": [{ "id": "loop.send-prompt", "path": "src/loop.ts", "symbol": "send" }] }
```

A source map needs `sourcesContent`, and the text of a source must be that of a file in the index. Maps of maps
(`sections`) aren't read.

| `match.status` | Meaning                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| `explicit`     | The run names the function, by `step_manifest` or `source_symbol`, and one step leads to it                  |
| `inferred`     | One step fits, but only after a `source_position`, a `source_map` or the span it started in (`parent_span`)  |
| `ambiguous`    | Several places or steps fit, or the evidence contradicts itself. All are listed and none is chosen           |
| `unmatched`    | `reason` says why. With `outside_flow` the `place` is known, but the flow around this start doesn't reach it |

A span name, a method name alone and a time never match anything. `parent_span` chooses a
step only when no other function of the flow in between could have made the call without a span of its own.

- **Steps.** `observed` means that a span ran in the function a step leads to, not that this call started it.
  `unknown` comes with a reason: `no_span` where the manifest names the function, `not_instrumented` where it doesn't,
  and `instrumentation_unknown` while the manifest of any program in the run is missing. **None of them means that
  the code didn't run.**
- **Order.** `startedAfter` lists the spans that started earlier, by `sequence` in one program, `parent` or `link`. Two
  spans without a path between them have no known order, and nothing says which one ended first. A number used twice
  (`repeated_sequence`) orders nothing, and parents and links that contradict each other (`conflicting_order`) are left out.
- **Attempts.** Spans of one operation in one function are `linked` when each but the first repeats an earlier one,
  `sequence` when one program only counted them, and `unordered` otherwise.
- **Failures.** `reported_error` is what the program saw. The `effect` is always `uncertain`: after a lost answer the
  work may have been done.
- **Status.** `ok` means that every span the programs made is here without a gap and that all of them named a step
  manifest you passed. Steps can still be `unknown`. Anything less is `partial`.
- **Coverage.** Spans held and `expected`, holes in each program's sequence, sampling, refused spans and steps by status
  stand beside each other. `expected` is unknown unless every program declared it.

For the evidence behind a step, pass the IDs in its `observation.spans` to `read_observations` as `ids`. Every read checks the
grant, the approval and its state again. Once a run is erased, the answer is `unavailable`, also when that happens
while it is put together.

[`src/fixtures/interrupted-loop`](src/fixtures/interrupted-loop) has two sanitized exports that the
[recovery fixtures](../../tests/e2e/recovery) record: a Loop that recovers from a send that failed, and one that
paused because an answer was lost and sent its prompt again when resumed, with one span left out on purpose. To change one, change the
recorder and copy what CI uploads as `recovery-observations`, with the build set to 40 times `a`.

The [System Explorer](#a-recorded-path) draws the answer over a flow by the step IDs, which are those of
`trace_flow` for the same index. Other clients can do the same.

### Requirements and code

A link connects something the owner approved in Heimdall to the code that carries it out. It shows where
a requirement lives. It doesn't show that the code works, so every answer about links has `checkOutcomes`
and `ownership` set to `unavailable`, and no link starts, approves or passes anything. What an independent
review said is in [`find_verification_gaps`](#what-is-not-verified).

The requirements are read live through `approvedRequirements@1` and never stored. Each scenario with a
Given, When and Then is one obligation, and so is approved text that no such scenario covers. A scenario
is named by its ID, such as `SC-2`, or by a digest of its title. The position in the text never counts, so
another order keeps every link. `list_scenarios` reads the scenarios in one Markdown file. Nobody approved
those, so they can't be linked: `quirky heimdall propose-requirements` is the way in.

`trace_requirements` answers in both directions:

| `of`                                           | Answer                                                          |
| ---------------------------------------------- | --------------------------------------------------------------- |
| nothing                                        | The objectives and the state of their approval                  |
| `{ objectiveId, requirementId?, scenarioId? }` | Every obligation with its links, and links whose text is gone   |
| `{ linkId }`                                   | Every version of a link, with who suggested and who decided     |
| `{ path, symbol?, was?, whole? }`              | The links that lead to a function, a test or anything in a file |
| `{ start, stepId }`                            | The links that lead to one step of `trace_flow`                 |
| `{ citations }`                                | The links that cover lines another answer cited                 |

`was` asks about a change instead of a place. It holds up to 8 other places that the change can stand for,
such as where a function was before it moved, or every function it may have become. Links on the code around
the changed place then count too. With `whole`, a function came, went or moved as a whole, so links on code
inside it count as well.

`citations` takes up to 128 pairs of `path` and `range` from an answer about the same index, such as those of
a suggested check. Each link then has `cited`, the positions of the lines it covers. A link on a function
covers the lines in it and the calls of it. A link on a step covers that one call, and neither another call of
the same function nor the code it leads to, which can have other callers. Read the `status` too, since links
that are only suggested, rejected or out of date are listed as well.

`propose_mapping` takes the obligation, the approval revision, the index and up to five targets. A target
is a `step` of a flow, a `range` of lines or one function by its `symbol`, a `test`, or `missing` for
behavior without code. Several targets are alternatives for one place. When another function does the same
and could be meant as well, or a contract has several handlers, the plugin adds them, and a person has to
choose.

`expects` adds a rule for recorded runs, because the text of a scenario is prose and nothing guesses
"exactly once" from its words:

```json
{ "rule": "once", "environments": ["ci"], "steps": "traces/steps.json" }
```

`once` says that each operation completes at most once in the linked function, in runs of one of these
environments. `steps` names a [step manifest](#observed-paths) of the workspace, and it counts only for a
run that recorded its digest. A rule needs a scenario and one function: it is refused with
`rule_needs_scenario` for other approved text, and with `rule_needs_one_function` for a step, a test, a gap
or several places. It is a part of the version that a person confirms, so another rule is another version.
The version that is still `confirmed` counts, the last decision first, or else the last one that a person
confirmed. A link says so with `counts`, and `successor` names the version that counts once a person rejects it.
A suggestion without a rule carries the notice `rule_left_out` when it would end one.

Anyone may suggest a link. Only somebody in a live [System Explorer](#system-explorer) panel can confirm or
reject it, which the host vouches for with `panels.session@1`. A program that holds the credentials of a
paired device can open a panel too, so the record says where a decision was made, not that a person was proven.

The status of a link is worked out on every read, against the approval and the index as they are now:

| Status        | When                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `confirmed`   | A person confirmed it, and the scenario and the code are both the same                               |
| `proposed`    | It holds, and nobody decided yet                                                                     |
| `rejected`    | A person said no. An agent can't suggest the same again, with or without `replaces` or a rule        |
| `stale`       | The scenario, the function, the test or what the function calls changed or is gone                   |
| `unresolved`  | Nobody can tell: several candidates, no code yet, a limit, an incomplete index, or another workspace |
| `unavailable` | There is no index, approval or file of links to compare                                              |

An edit elsewhere in the file, a renamed file or another handler above this one doesn't make a link stale.
A function that went to another file keeps its link, with the notice `moved`, when it is the only one with
this code in a complete index. Two states of a workspace can't tell a move from a copy whose original was
deleted, so both look like a move. `source_advanced` says that the brief changed around the same words.

A rejected version with a rule blocks that rule there, also for other environments. The link without a rule
can still be suggested.

An obligation is `confirmed` when a step or a range is. A test alone leaves it `unmapped` with the reason
`tests_only`. A confirmed gap keeps it `unresolved` until a person confirms a link that names the gap in
`replaces`, or rejects the gap. An edit to the scenario or to the function that the gap is near doesn't fill
it: the obligation is then `stale`, also when another link holds. A link closes a gap only for as long as it
is `confirmed` itself, and only a gap that was there before it.

`code-mappings.db` holds IDs, digests, places, rules, decisions and the words of whoever suggested or rejected a
link. It holds no text of a requirement, a scenario, a title or source. It keeps up to 2,000 links for a
project, 20 decided versions of one link and 100 events for each. Past a limit, a new one is refused with
`too_many_mappings`, and no link that somebody ever decided about makes way. Links are deleted when the
project's grant ends. A project that is detached keeps them, but nobody can read them until it is back. A
file that is damaged or comes from a newer version stays as it is, and the answers then say
`mappings_unavailable`.

### What is not verified

`find_verification_gaps` puts four facts beside each other and never derives one from another:

- `planned`: whether a task of the active plan names the requirement
- the links of each obligation, as in `trace_requirements`
- with `before`, the changes between that index and this one: `changeIds` are in linked code, and
  `unresolvedChangeIds` are near it, but nobody can say that they are the linked code, such as after a
  function was split. Callbacks with the same name differ in a number, which follows their order in the file.
  When only the number is different, the change is listed here, or nowhere once the link is found in this index.
  `linkedCodeCompared` is false when the comparison left linked code out, so an empty list says nothing
- the verdict of Heimdall's independent verifier, read live through `approvedRequirements.verdicts@1`

`verified` is true only when an independent review passed and the verifier says that it applies to the files
as they are at `asOfMs`. `contradicted` is set only when such a review found the requirement partly met or not
met. The plugin compares no test, configuration or environment itself, and shows a verdict only beside the
objective, revision, requirement, approved words and workspace it was made for. Otherwise `coverage` says what
is missing, and `why` gives the reasons, the most important first:

| `coverage`                 | When                                                                       |
| -------------------------- | -------------------------------------------------------------------------- |
| `no_result`                | Nobody reviewed the requirement                                            |
| `result_stale`             | The files, the approved words, the check or the review setup changed since |
| `result_unavailable`       | The review can't settle it, or files changed while it ran                  |
| `verification_unavailable` | The workspace or Heimdall couldn't be read, or it is another workspace     |
| `contradicted`             | The review of the current files found that it isn't met                    |

A verdict belongs to a requirement, not to one of its scenarios, so `requirements` has each one once. A
`findingId` stays the same after an edit that has nothing to do with it. `compared.unlinked` counts changes
that no link leads to. Without `of`, the answer is about the only objective that runs in the workspace, and
`objective_needed` lists them when there are several.

`show` picks the obligations: `gaps` (the default), `attention`, which leaves out a missing pass when the whole
answer already explains it, `changed` or `all`. The counts are always about the whole objective. Later pages
come from the first reading, for one minute, after the grant, the approval and the indexes were checked again.
`find_verification_gaps@1` gives the host the same answer, and it starts no review and no repair.
The host asks it with `show: "changed"` for each comparison of a turn or a review, and says below the changes
which approved requirements they touch and whether each one is verified. That verdict is about the workspace
now, not about the two versions. The plugin keeps only the last few indexes of pinned trees, and the review
says so when those of an older comparison are gone. The phone app gets it as the last lines of the summary.
Without an approved objective, or with a version of this plugin from before this operation, the comparison
stays as it was. So does the page of a pull request or merge request, which names a repository and not the
workspace of an objective.

With the same answer it asks `find_behavior_drift` about runs of exactly these two versions, and adds up to three
findings and how many runs name a version that isn't indexed. A review compares trees, so a run of a commit counts
only when a `head` or `base` index of that commit is there. Each line names its run, and none of them is a verdict.

### Where runs disagree

`find_behavior_drift` holds the [rules](#requirements-and-code) that a person confirmed against recorded runs. It
judges no requirement, starts nothing and stores nothing. Five outcomes stay apart, and `counts` has one number
for each:

| Outcome                 | Where          | When                                                                                      |
| ----------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| Changed implementation  | `changes`      | The linked function differs between two indexes. It says nothing about runs               |
| Observed counterexample | `findings`     | One operation reported success more than once in the linked function, in one run          |
| Missing check           | `missingCheck` | No independent review looked at the requirement                                           |
| Tried again             | `retries`      | An attempt failed and a later one completed. Whether the first had the effect isn't known |
| Insufficient evidence   | `insufficient` | Anything else that leaves the question open, each with its `reason`                       |

A finding names the run, the build, the spans, the function with its lines and digest, and the approved words. It
is one occurrence and no verdict: `proof` keeps what the independent review says. Its `id` stays the same after
another import, a new index or a review. `none_seen` is no pass, and a run never makes a requirement verified.

- **Give each piece of work an operation ID of its own**, and keep it when the work is tried again. Two test cases
  that share one look like a duplicate, and without an ID nothing can be counted.
- A run is compared only when an index of its exact build is there, of the commit or of the file manifest. Runs of
  the asked index and of `before` are read. Those of other versions are only listed. A run of `before` says nothing
  about the asked version, so each place that uses one says so.
- Nothing is flagged from time, order alone or span names. A missing parent, sampling, a span without an outcome or
  a place that several functions fit leaves it open.
- What runs in a callback of the linked function stays open as `place_ambiguous`, since one call can run it more
  than once. Link the callback itself to have it judged.
- One call can record several steps of a function. Completions that name different steps don't count as two, and
  the reason is then `several_steps`.
- When the approved words changed since the rule was confirmed, the reason is `rule_outdated` until a person
  confirms it again. After a change of the code the rule still counts, and `confirmedForEarlierCode` says so.
- Without `before`, `changes` compares with the latest `base` index of the workspace. `baseline_unavailable` in
  `limits` says that there was none.
- When a run is erased or changes while the question is answered, the answer is `stale` with `spans_changed`.

It can be wrong in ways that the spans don't show. It misses a second effect in code that records no span, when the
run says that it is complete. It flags a second call that returned early without an effect, and two pieces of work
with one operation ID. The spans don't say which configuration a run used.

An answer has up to 10 findings and 16 rules in at most 40 KiB. `omitted` counts the rest. One question reads up to
8 runs. `text` has the whole answer in words. `runsOnly` leaves out verdicts and changes.

The analyzer is measured on a fixed set of 27 cases, whose truth was labeled by somebody who hadn't seen the
expected results. CI keeps the numbers as `code-intelligence-drift.json`. They show a regression, not how often
findings are right in practice, because the cases were chosen by hand.

### Cited answers for a prompt

`cited_summary` answers a question for `trace_flow`, `change_impact` or `compare_behavior` in at most
`maxBytes` of UTF-8 text (1,024 to 8,000, 3,000 by default). The question is the tool's own input with its name:

```json
{
  "question": {
    "ask": "change_impact",
    "index": { "workspaceId": "worktree:…" },
    "start": { "path": "src/main/plugins/plugin-list.ts", "symbol": "listPlugins" }
  }
}
```

It reads the first page of that tool, so the steps, IDs and citations are the same. `text` holds one
line for each step or change with its `path:line`. `cursor` goes on after the last line, in the tool the
question names. Names are cut, and line breaks in them are removed.

An equal question about the same indexes is walked once, also when several callers ask at the same time.
Each caller's grant is still checked, before and after. `requestId` names a request, so that the same
caller can stop it with `cancel`. When one caller stops, the others still get their answer.

`affected_consumers@1` is for a question to the owner of a domain. It takes `index`, up to 10 `starts`
and `depth?`, and returns the IDs and citations of what depends on them: no names and no source text.

These read what is there. None of them builds an index, and an answer of `unavailable` or `stale` says
why. Callers go on without it. [`flow-query-examples.json`](./src/contracts/flow-query-examples.json)
holds a small workspace with a question for each tool and what every client must get for it.
`npm run measure:queries` records the tool calls and estimated tokens of four consumers that ask the
same question, beside reading the cited files again.

| Who asks       | How                                                            |
| -------------- | -------------------------------------------------------------- |
| An agent       | The project tool, through `quirky plugin call` or MCP          |
| Planning chats | The `code-path` tool of a session, answered by the host        |
| Heimdall       | `quirky heimdall create objective --flow-queries`              |
| Loops          | `quirky loop create --flow-queries`                            |
| Pipelines      | The `stage_behavior` tool of a run, through a declared request |
| Ownership      | `ownership_resume` for a question, through a declared request  |

### Native clients

The plugin provides `trace_flow@1`, `change_impact@1`, `compare_behavior@1`, `cited_summary@1`,
`analyze_failure@1`, `observation_status@1`, `read_observations@1`, `match_observations@1`,
`find_verification_gaps@1` and `find_behavior_drift@1` to the host itself (`quirky.host`). A window, the CLI or a paired device calls `plugins.readProvider` with the input of
the tool and gets the same answer. See [plugin development](../../docs/readme/plugin-development.md#reads-by-the-app-itself).

Two more operations are only for the host, which uses them to review a turn or another pair of trees:

- `index_pinned_tree@1` takes `{ operationId, workspaceId, pin, within?, cancel? }` and indexes a
  [tree the host pinned](../../docs/readme/plugin-sdk.md#pinned-trees). Each call does up to 15 seconds
  of work and answers `building` with its progress, `ready` with a `generationId`, `cancelled` or
  `unavailable`. Call it again with the same `operationId` to go on, or with `cancel` to stop.
- `saved_indexes@1` takes `{ workspaceId }` and finds the `baseline` that was made from earlier texts
  and the `current` index of the saved files, or null for each that is missing or that an older
  analyzer made. It builds neither. For a folder without Git they are the only two sides there can be,
  and nothing says that they enclose one turn.

`behavior_drift_counts@1` is only for Evaluations (`quirky.evaluations`). It takes no input and answers with numbers:
`rules`, and how many of them are `true`, `disputed`, `missed` or `unknown`. `true` and `missed` compare a finding,
or none, with a review of the current files that found the requirement partly met or not met, and only when the
requirement has one scenario. `disputed` is a finding beside a review that passed. A review judges a whole
requirement, so it may have found something else than the runs show. Only runs of the saved files count. The
operation looks at up to 4 running objectives for up to 20 seconds, and `complete` is false when a rule can be
missing.

## System Explorer

A panel that shows which parts of a system rely on a capability. Open **System Explorer** from the
menu of a workspace, or **Open System Explorer** from the command palette. On a paired desktop it is
in the **New tab** menu, and the phone app lists it with the other plugin panels of the host. It never
builds an index on its own. Use **Build index** the first time and **Update index** after a change. It
opens on the newest index of the project, but picks a `base` index only when there is no other.

The panel starts with a list of capabilities, grouped by subsystem or by the plugin that declares
them. Narrow it by name, contract, where it is used from and where it is answered. A question such as
`What relies on plugins:list?` fills in those fields, so you see how it was understood. A question the
index can't answer is refused. No model is needed for this.

Open a capability to see what answers it, then **Used by** or **Leads to**, a step at a time, down to
the cited lines. When several places answer one name, the panel follows none of them until you choose.
A place that is already on the path is marked and ends it.

| Key                                                      | Action                                 |
| -------------------------------------------------------- | -------------------------------------- |
| <kbd>↓</kbd> in the search box                           | Go to the items                        |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Move between items                     |
| <kbd>→</kbd> <kbd>←</kbd>                                | Open and close, or go in and out       |
| <kbd>Enter</kbd>                                         | Open an item, or show the cited source |
| <kbd>Esc</kbd> or <kbd>Option</kbd>+<kbd>←</kbd>         | Go back to where you were              |
| Letters                                                  | Go to the next item with that name     |

**List** and **Diagram** are two layouts of the same items. Names, keys and what a screen reader says
don't change between them, so nothing needs the diagram.

**Open file** and **Open changes** use
[`fileReferences.source@1`](../../docs/readme/plugin-sdk.md#cited-source-lines). The host seals the
workspace, version, file, side and lines in a reference, and checks them again each time it is used.
Changed or deleted source is never shown or opened. A paired device reads the same few cited lines,
and can open nothing.

A worktree ID ends in a path on the host. In every answer to a paired device, `workspaceId` and
`workspaces` hold an ID of the form `worktree:<digest>/<folder name>` instead. The digest is keyed with
a secret of this host, so a device can't check a guessed path against it. The panel, the tools
and the provider reads take that ID back, and the real one too.

While it is shown, the panel asks every 15 seconds whether its project is still granted and its index
is still there. Without the grant it clears everything. After the index was replaced it reads the same
place again from the new one. Without a connection it hides everything until the host answers again.

Each click asks for one page, of up to 50 capabilities or about 40 KiB of steps. Closing an item that
is still loading stops its question on the host. A constant is listed by its place in the code, because
the index only holds a digest of its text, but a search for that text finds it.

### What if a step fails

Select a step, a handler or a place, choose how it fails under **If the selected step**, and choose **Show what
happens**. The panel shows the answer of [`analyze_failure`](#when-a-step-fails) as lists: how many steps are in each
category, the first risk, what stops, goes on or recovers, the limits on retries and what isn't known. A step that the
selected place leads to fails for the start of the path. A step that uses it fails for that caller.

Each line cites its source. <kbd>Esc</kbd> closes that source and returns to the line, and then closes the failure and
returns to the tree. A paired device gets the same lists.

**Suggested checks** has the proposals of [`suggest_checks`](#checks-for-a-failure). **Add to review notes** puts one
of them among the review notes of the workspace, at the call that fails, through
[`reviewNotes@1`](../../docs/readme/plugin-sdk.md#review-notes). You send or delete it there like any other note, and
in a Git worktree you can edit it in the diff. A folder has no diff, so a note there opens its file.
The panel adds a check once, and refuses when the file changed since it was indexed or is on another computer.
Opening or closing any of this adds no note, builds no index and runs no check.

When a confirmed link that still holds ties the code of a check to a scenario, the check names it under **Approved for
this code**, and the name opens it in [**Requirements**](#requirements). The first <kbd>Esc</kbd> there closes the
requirement, and the next one returns to the check. The scenario was approved for the code and not for the check, whose
expectations stay guesses. Suggested, rejected, unresolved and outdated links aren't shown. The line is read again with
the links every 15 seconds and is stored nowhere, also not in a review note. Without Heimdall or its grant, the checks
read as they do without links.

While you compare two versions, **Changed in this comparison** lists what is different in the functions that the failure
goes through, and **Show change** selects it in the tree. It says when it leaves something out. Without a comparison,
the panel lists what changed since a `base` index of the workspace, if there is one.

### Requirements

**Requirements** lists what you approved for an objective in Heimdall, with the code that
[each scenario is linked to](#requirements-and-code). It works for a Git worktree and for a folder, and an
objective whose workspace is gone keeps its list. The list starts with what **Needs attention**: a scenario
without a link, a suggestion, a link that is out of date, one that nobody can settle, or a requirement that no
current review verifies. A suggestion that would start or end a rule for recorded runs is there too, also beside a
link that holds. **All requirements** adds the rest, and **For the selected step** shows only what leads
to the item you selected in the tree. When you compare two versions, that can be a change, also of a function
that moved or is gone.

Open a line to read the approved words and the links below them. **Show source** opens the cited lines, and
**Show path** opens the place in the tree. **Back** returns to what you had there. **Link the selected step**
suggests a link for the step, handler or place that you selected, with your reason. Your own suggestion waits
for **Confirm** like any other. When a link has several places, you choose one before you can confirm it, and
none is chosen for you. **Reject** takes an optional reason. A rejected link stays in the list, and
**History** says when and on what kind of device each decision was made.

**Proof** in an open line has the answer of [`find_verification_gaps`](#what-is-not-verified) for its requirement:

- **Planned** says whether a task covers it, and never that the task did it.
- **Verified** and **Contradicted** are only true while an independent review of the current files says so. Else
  the line gives the reason, such as files that changed after the review or while it ran.
- **Review** has the time, the machine and the evidence ID of that review, which you can copy and find in
  Heimdall. **Other reviews** lists up to 10 more when you open it.
- **Tests linked** names the tests, and says that no result is known for one of them alone.
- **Changed here** is there while you compare two versions. It names each change in the linked code, and
  **Show change** selects it in the tree. When more than one function fits, it says that nobody can tell which.
  It says that nothing changed only when all of the linked code was compared.
  The verdict is always about the workspace as it is now, and not about the versions you compare.

**Recorded runs** below it is there when a link has a [rule](#requirements-and-code) that counts. It has what
[`find_behavior_drift`](#where-runs-disagree) finds in runs of the versions on the screen, and no verdict:

- **Observed otherwise** has one operation that completed more than once in one run, with the run, the commit it
  says it used and each attempt. The operation is named by the start of its [digest](#recorded-spans), because its ID isn't
  stored. **Show source** opens the function as that run had it, and **Show recorded path**
  draws the [path](#a-recorded-path) from the index of that commit, also when another one is open.
- **Tried again** has attempts that failed before one completed, and **Not known** says what leaves the question open.
- **Nothing seen** counts runs without a disagreement, and says that they don't verify the requirement. Runs of
  the version before have a line of their own.
- **To reproduce it** names the linked tests, the commit and the environment. Nothing is run or written.

A line above the list counts the scenarios that a run disagrees with, and leads to each of them. The list never
waits for runs. They are asked for when it is there, and the block says so when they couldn't be compared. When a
run was erased, the panel drops everything it showed about runs within 15 seconds.

A link with a rule says in which environments it is checked. Before **Confirm** it says what the rule needs to be
true, and **Reject** says which rule counts afterwards.

Lines above the list count the requirements and say when they were checked, what couldn't be read or compared,
and how many changes no requirement is linked to.

The list says why it is empty: the objective tracks no requirements, its first approval is still open,
another version of Quirky wrote it, its record is damaged, or Heimdall isn't running. Without an index it
still lists the approved words, and says that nobody can tell which links hold. It says that nothing needs
attention only when everything was read, and the index is of the files as they are now.

The panel looks at the list again every 15 seconds while it is open, and keeps what you are writing. In a large
workspace, where checking the files takes long, it waits up to 2 minutes, and still checks the grant every time.
A decision names the version of the link on your screen, so it is refused when somebody else decided first.
<kbd>Esc</kbd> closes the source, then the form, then the line, and then the list. A phone and a paired
desktop get the same list and the same buttons.

### A recorded path

When the owner approved a [recorded run](#recorded-spans) of the project, the panel lists it under **Recorded run**.
Select a capability or a place, name the step manifest and any source maps, and choose **Show recorded path**. The
path starts at the handler or place you are in, and is the answer of [`match_observations`](#observed-paths):

- Each step of the tree is marked ● recorded, ◐ unclear or ○ not known, with the reason in words. Steps that the
  question didn't reach have no mark.
- The list below it says the same as text, with the spans, their known order, attempts, failures and what is missing.
  **Show evidence** reads the spans behind a step again.

A step without a span is never said to have been skipped, and the lines of the diagram don't change, because a span
doesn't tell which call started it. The path names its run and build. It goes away when you choose or build another
index, and a run of another build is refused, so choose **Last commit** or the commit the run recorded.

Every read checks the grant and the approval again. While a path is shown, the panel also asks every 15 seconds
whether the run is still there, and drops the path once it isn't. A path that you opened from a requirement is drawn
from the index of its run. It says so, and marks no step of the tree while another index is open. A reload keeps only which run and start were
shown, and asks for them again. A paired device sees the same answer.

### Opening it from a turn, a review or a range

The plugin provides `open_context@1` to the host itself. It keeps what the panel should start with and
answers with a `resourceId`:

```json
{
  "kind": "review",
  "subject": "review-7",
  "label": "Fix the plugin list",
  "index": { "workspaceId": "worktree:…" },
  "starts": [{ "path": "src/main/plugins/plugin-list.ts", "symbol": "listPlugins" }]
}
```

`kind` is `turn`, `review`, `range` or `owner`. `index` is a workspace view or a `generationId`.
`starts` holds up to 50 places or contracts, as in `trace_flow`. Without any, `query` can hold the
fields of the search. Then open the panel with that ID:

```ts
openPluginPanelFromHost('quirky.code-intelligence', 'explorer', {
  slotId: 'explorer-workspace',
  projectKey,
  resourceId
})
```

With `"before": { "generationId": "…" }` beside a `generationId` in `index`, the context is a
comparison. The panel then starts with the behavioral changes between the two versions, a page at a time
and in the order of [`compare_behavior`](#comparing-two-sources). Each one holds what both versions say
with their cited lines, the steps that came or went, what could follow, what isn't known and the way on
from the changed code. Below them it says what the comparison left out. `paths` limits it to those files.

The host keeps such a context for each comparison it makes of a turn, a branch or a merge request, and
the review offers it as **Show in System Explorer**. In the phone app this is in the diff review. A phone
app from before this still gets the summary in words, and an older plugin only costs the link.

The panel reads the context by its ID when it opens, comes back or runs a query in it. A context is
removed with the grant of its project or workspace, and the panel then says so and shows every capability.
One that was opened after its index was gone names no workspace, so only the project's grant removes it.

## Limits

- A snapshot holds up to 20,000 files or 256 MiB. In this repository an indexed file takes about 8 KiB,
  so the quota is reached at some 12,000 files. Use `within` to index one folder of a larger
  repository. The settings above that folder are read too.
- Without `extends` from a package, `rootDirs`, `typeRoots` or a bundler's own aliases, some imports
  resolve as `external` or `unresolved`.
- `match_observations` reads up to 2,000 spans in one question. `omitted.spans` counts the rest. Ask for one
  `trace` to see them.
- Workspaces over SSH answer `peer_unsupported`. Install the plugin on the host that owns the files.
- Hosts without `sourceSnapshots@1` refuse the plugin before it starts.

## Independent build and verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
npm run benchmark:index -- report.json /path/to/quirky
npm run benchmark:explorer -- explorer.json
npm run trace:repository -- trace.json /path/to/quirky
npm run replay:recovery -- replay.json /path/to/quirky /path/to/recorded-spans
npm run measure:queries -- query-cost.json /path/to/quirky
npm run compare:cases -- records.json /path/to/quirky
QUIRKY_DRIFT_REPORT="$PWD/drift.json" npx vitest run src/drift/drift-measurement.test.ts
```

The benchmark indexes a slice of the Quirky repository and records times, files parsed, peak memory,
cached bytes and a refresh that runs out of quota. CI keeps its report as
`code-intelligence-index.json` in the `standalone-plugin-kit` artifact. The trace follows
`plugins:list` and what Pipelines asks of Workstreams through the real source, asks what happens when the
answer to a worker launch is lost, and is kept as
`code-intelligence-trace.json`. The replay matches the spans that the interrupted Loop fixture recorded in the
same CI run to the commit it ran on, asks again after a restart, and is kept as `code-intelligence-replay.json`.
The explorer benchmark pages through 3,000 capabilities that call each other in a circle. It records the
time, bytes and modules read of each page and of a question that is cancelled, and is kept as
`code-intelligence-explorer.json`.

`npm run compare:cases` asks `compare_behavior` about the built-in behaviour cases of the
[Evaluations plugin](../evaluations/README.md), which gives the answers to one of two reviewers. It reads
the files of a case and none of its answers. `plugins/evaluations/src/seeds/behavior-records.json` holds
what it wrote. CI writes it again as `code-intelligence-cases.json` and fails when anything but the times,
the commit and the run differs. After a change to the comparison or a case, commit that change, run the
command, and copy its file over the old one. Never edit the file by hand. For a plan of your own, name a
JSON file with a list of cases as the third argument. Only cases that carry their own files work.
