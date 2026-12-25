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

Version 2 adds `scope.consult`, `scope.consultations`, `scope.answerConsultation`, `scope.escalateConsultation` and `scope.withdrawConsultation` for [`quirky.ownership`](../ownership/README.md). A consultation is an ordinary decision that names a domain owner. That owner answers it, or it goes to you. The liaison can't answer one. Version 1 routes and events are unchanged, so a consultation settled by a domain owner sends no `scope.decision.settled` event.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
