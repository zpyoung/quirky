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

- declarations with a name that is unique in the file, a range, a digest and a digest of the signature
- imports, exports and re-exports
- calls, `new`, JSX components and tagged templates, with callbacks and values passed by name
- tests from Vitest, Jest, Playwright, Mocha, Bun and Node, and lookalikes marked `certain: false`
- guards, the branches they open, and `try`, `catch` and `finally` regions
- returns, throws, writes to outer state, deletes, `await` and `yield`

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

Every generation says `semantics: "syntax"`. Quirky has no contract yet that shares results from a
language service, so types are never used. The field is part of the generation's identity, so an
index with semantic results can't be mistaken for this one later.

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
paths, import specifiers, ranges and digests. It never holds source text, string literals or test
titles.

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

A refresh works for up to about 15 seconds per call. While it answers `building`, call it again with
the same input. Later calls and later refreshes reuse finished files.

`coverage` counts what was left out and how calls were resolved. `complete` is false when a file
couldn't be captured, had syntax errors or couldn't be parsed, or when a settings file couldn't be read.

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
```

The benchmark indexes a slice of the Quirky repository and records times, files parsed, peak memory,
cached bytes and a refresh that runs out of quota. CI keeps its report as
`code-intelligence-index.json` in the `standalone-plugin-kit` artifact.
