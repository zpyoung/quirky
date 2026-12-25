# Quirky Workstreams Plugin (`quirky.workstreams`)

First-party API 2 plugin owning Workstreams: identity, home folders and documents (`brief.md`, `plan.md`, `log.md`), multi-repo and remote workspace membership, owned worktree lifecycle, orchestrator and liaison supervision, todos, activity, standing rules, batched decisions, restricted one-off execution scopes, two-phase safe close, archive search, and reopen.

## Breaking Upgrade Notes

- **Finish active native workstreams and save important documents before upgrading.** Native Workstreams do not resume or auto-migrate after cutover.
- **Prior native files are left untouched.** Legacy profile JSON records, workstream home folders, documents, worktrees, branches, and sessions are never modified, adopted, resumed, or deleted automatically.
- **Plugin-owned storage.** All new Workstreams live in private SQLite storage (`workstreams.db`) inside the plugin's profile directory.

## Decisions and the liaison

A question is asked of you in Needs you unless the liaison can answer it: it is on, has a running session, and the question is not irreversible or a scope change. The liaison is then sent the question and has 3 minutes to settle it under a standing rule or pass it on before it moves to you. A consultation, described below, waits for its domain owner instead. An answer already accepted from Needs you wins over a later one in this plugin's panel or tools; see [recovery guarantees](../../docs/reference/recovery-guarantees.md) for when it can't.

Upgrading to this release asks you to approve the plugin again. Questions already waiting on a liaison that can't answer them then reach Needs you together, one alert each.

## Inter-Plugin v1 Providers

- **For `quirky.pipelines` (#1058) and generic scope consumers:** `scope.get`, `scope.changes`, `scope.acquire`, `scope.renew`, `scope.release`, `scope.startWorker`, `scope.report`, `scope.requestDecision`. The host sends `scope.renew` for each scoped read, so a consumer declares it but never calls it.
- **For `quirky.pipelines`:** `scope.list` names active workstreams. `scope.testMetadata` reports what a local member's root manifests say about its tests. It runs nothing and returns no file contents. Members on another host are `peer_unsupported`. `scope.decisionStatus` says who answers one of the caller's own questions next, by when, and whether it reached Needs you. It changes nothing and returns no question or answer.
- **For `quirky.issues` (#1057):** `work.create`, `operations.get`, `workflows.catalog`, `workflows.find`, `workflows.launch`, `workflows.resume`, `workflows.status`.

- **For `quirky.project-resources`:** `workstreams.list` names Workstreams with their status, by ID or page by page without archived ones. `captures.resolve` says whether one Workstream still exists. Neither says anything about members, sessions, paths or restricted scopes. `resources.changed` reports that a linked resource changed, is missing, was superseded, can't be reached or points somewhere else, with the earlier and the current revision. Each open Workstream notes it once in its activity. Nothing is run, blocked or invalidated, and the Workstream's revision stays the same.

- **To start from saved resources, for `quirky.project-resources`:** `work.createFromResources` 1 creates a Workstream without a tracker from a draft someone reviewed. The operation ID, source and approval must all name that draft's digest, and the first coordinator starts with the reviewed permissions or not at all. `operations.get` 2 says what became of it and, separately, of its coordinator. That is `confirmed` or `refused` only when the host answered so, `pending` while it starts, and otherwise `unknown`, because an agent may be open. Neither route can see an operation from Issues.

## Linked resources

A Workstream shows the resources and collections that Project Resources links to it. Project Resources owns each link, with its purpose, note and revision, and this plugin stores nothing about it. Linking never claims a workspace, attaches a member, changes a lease or adds to `createdResources`, so close and reopen treat the Workstream as before. A link names the Workstream by its ID, so it is still there after a reopen. A row also shows when Project Resources last found its source changed, missing, replaced or out of reach.

The panel keeps links, observed use and verified input apart. Only links are recorded today. When Project Resources is off or not shared with the project, the section says so and everything else works.

Version 2 adds `scope.consult`, `scope.consultations`, `scope.answerConsultation`, `scope.escalateConsultation` and `scope.withdrawConsultation` for [`quirky.ownership`](../ownership/README.md). A consultation is an ordinary decision that names a domain owner. That owner answers it, or it goes to you. The liaison can't answer one. Version 1 routes and events are unchanged, so a consultation settled by a domain owner sends no `scope.decision.settled` event.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
