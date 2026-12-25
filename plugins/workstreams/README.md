# Quirky Workstreams Plugin (`quirky.workstreams`)

First-party API 2 plugin owning Workstreams: identity, home folders and documents (`brief.md`, `plan.md`, `log.md`), multi-repo and remote workspace membership, owned worktree lifecycle, orchestrator and liaison supervision, todos, activity, standing rules, batched decisions, restricted one-off execution scopes, two-phase safe close, archive search, and reopen.

## Breaking Upgrade Notes

- **Finish active native workstreams and save important documents before upgrading.** Native Workstreams do not resume or auto-migrate after cutover.
- **Prior native files are left untouched.** Legacy profile JSON records, workstream home folders, documents, worktrees, branches, and sessions are never modified, adopted, resumed, or deleted automatically.
- **Plugin-owned storage.** All new Workstreams live in private SQLite storage (`workstreams.db`) inside the plugin's profile directory.

## Inter-Plugin v1 Providers

- **For `quirky.pipelines` (#1058) and generic scope consumers:** `scope.get`, `scope.changes`, `scope.acquire`, `scope.release`, `scope.startWorker`, `scope.report`, `scope.requestDecision`.
- **For `quirky.pipelines`:** `scope.list` names active workstreams. `scope.testMetadata` reports what a local member's root manifests say about its tests. It runs nothing and returns no file contents. Members on another host are `peer_unsupported`.
- **For `quirky.issues` (#1057):** `work.create`, `operations.get`, `workflows.catalog`, `workflows.find`, `workflows.launch`, `workflows.resume`, `workflows.status`.

- **For `quirky.project-resources`:** `workstreams.list` names Workstreams with their status, by ID or page by page without archived ones. `captures.resolve` says whether one Workstream still exists. Neither says anything about members, sessions, paths or restricted scopes.

## Linked resources

A Workstream shows the resources and collections that Project Resources links to it. Project Resources owns each link, with its purpose, note and revision, and this plugin stores nothing about it. Linking never claims a workspace, attaches a member, changes a lease or adds to `createdResources`, so close and reopen treat the Workstream as before. A link names the Workstream by its ID, so it is still there after a reopen.

The panel keeps links, observed use and verified input apart. Only links are recorded today. When Project Resources is off or not shared with the project, the section says so and everything else works.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
