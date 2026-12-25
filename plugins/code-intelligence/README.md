# Quirky Code Intelligence Plugin (`quirky.code-intelligence`)

First-party API 2 plugin that indexes the TypeScript and JavaScript of a workspace. It is an
experiment and stays off until the owner approves it and grants a project. It needs no model, graph
database or language service.

The index runs on the host that owns the files. A paired desktop or phone runs the tools there and
receives names and positions, never source text.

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

## Where it is stored

`code-intelligence.db` in the plugin's profile directory on the owning host. It holds names, relative
paths, import specifiers, ranges and digests. It never holds source text or test titles. The only
string literals it holds are names of contracts, such as `plugins:list`, taken from the calls and
manifests above. Of a constant with the shape of such a name it holds a digest. A
string with a space or a URL is never kept.

The host's `records` contract isn't used. It partitions data by the plugin's whole set of granted
projects and can't delete.

The quota is 100 MiB. When it is full, the least recently used index of another view or workspace is
removed first. Data of a project or workspace that is no longer granted is removed by the next tool
call or the hourly sweep. The same goes for a workspace that moved to another project. A database file that
is damaged when the plugin starts is replaced by an empty one. If the owner withdraws the _last_ project, the host stops the plugin, so the
file stays until a project is granted again or the plugin's data is deleted.

## Tools

The caller needs access to the project. Use `quirky plugin tools quirky.code-intelligence`.

| Tool             | Input                                                                  |
| ---------------- | ---------------------------------------------------------------------- |
| `refresh_index`  | `operationId`, `workspaceId`, `tree?`, `base?`, `within?`, `overlays?` |
| `index_status`   | the same without `operationId`                                         |
| `cancel_refresh` | `operationId`                                                          |
| `list_modules`   | `generationId`, `cursor?`, `limit?`                                    |
| `read_module`    | `generationId`, `path`, `section`, `cursor?`                           |
| `trace_flow`     | `index`, `start`, `depth?`, `nodes?`, `requireCurrent?`, `cursor?`     |
| `change_impact`  | the same and `relatedTests?`                                           |

The Avatar and Pi-Bolt chats can use all of them in a project you granted. `refresh_index` and
`cancel_refresh` change only the index, never the workspace, and count as actions that change something.
The others are declared reads. 1.1.0 added this, so approve the plugin again after the update.

A refresh works for up to about 15 seconds per call. While it answers `building`, call it again with
the same input. Later calls and later refreshes reuse finished files.

`coverage` counts what was left out and how calls were resolved. `complete` is false when a file
couldn't be captured, had syntax errors or couldn't be parsed, or when a settings file couldn't be read.

### Following a capability

`trace_flow` goes from a start to what it leads to, with its nearest callers. `change_impact` goes
the other way, to every caller, sender, importer and test. `index` is a `generationId`, or a
`workspaceId` with the view it was indexed with. `start` is a file and a symbol, or a contract:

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

### Native clients

The plugin provides `trace_flow@1` and `change_impact@1` to the host itself (`quirky.host`). A window,
the CLI or a paired device calls `plugins.readProvider` with the input of the tool and gets the same
answer. See [plugin development](../../docs/readme/plugin-development.md#reads-by-the-app-itself).

## Limits

- A snapshot holds up to 20,000 files or 256 MiB. Use `within` to index one folder of a larger
  repository. The settings above that folder are read too.
- Without `extends` from a package, `rootDirs`, `typeRoots` or a bundler's own aliases, some imports
  resolve as `external` or `unresolved`.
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
npm run trace:repository -- trace.json /path/to/quirky
```

The benchmark indexes a slice of the Quirky repository and records times, files parsed, peak memory,
cached bytes and a refresh that runs out of quota. CI keeps its report as
`code-intelligence-index.json` in the `standalone-plugin-kit` artifact. The trace follows
`plugins:list` and what Pipelines asks of Workstreams through the real source, and is kept as
`code-intelligence-trace.json`.
