# Quirky Workstreams Plugin (`quirky.workstreams`)

First-party API 2 plugin owning Workstreams: identity, home folders and documents (`brief.md`, `plan.md`, `log.md`), multi-repo and remote workspace membership, owned worktree lifecycle, orchestrator and liaison supervision, todos, activity, standing rules, batched decisions, restricted one-off execution scopes, two-phase safe close, archive search, and reopen.

## Breaking Upgrade Notes

- **Finish active native workstreams and save important documents before upgrading.** Native Workstreams do not resume or auto-migrate after cutover.
- **Prior native files are left untouched.** Legacy profile JSON records, workstream home folders, documents, worktrees, branches, and sessions are never modified, adopted, resumed, or deleted automatically.
- **Plugin-owned storage.** All new Workstreams live in private SQLite storage (`workstreams.db`) inside the plugin's profile directory.

## Decisions and the liaison

A question is asked of you in Needs you unless the liaison can answer it: it is on, has a running session, and the question is not irreversible or a scope change. The liaison is then sent the question and has 3 minutes to settle it under a standing rule or pass it on before it moves to you. A consultation, described below, waits for its domain owner instead. An answer already accepted from Needs you wins over a later one in this plugin's panel or tools; see [recovery guarantees](../../docs/reference/recovery-guarantees.md) for when it can't.

Upgrading to this release asks you to approve the plugin again. Questions already waiting on a liaison that can't answer them then reach Needs you together, one alert each.

### When an agent on a paired device asks to close

An agent on a paired device can't close a workstream itself. `workstreams_close_commit` asks you in Needs you instead, and nothing is stopped, archived or deleted until you approve. You aren't asked when you archive the workstream yourself, and an agent on this computer still closes one at once.

- **The question** names the workstream and each checkout that would be deleted, with its branch, its commit and how many commits aren't pushed, or that Quirky can't tell.
- **Who can answer:** only you, in Needs you on this computer or on a paired phone. The panel's Approve button and `workstreams_decision_settle` are refused. An approval given from a paired computer closes nothing.
- **What you approve** is those checkouts at those commits. If you reopen the workstream, its members change, or a checkout is gone or has another commit or branch, uncommitted changes, more unpushed commits, a push state Quirky can no longer tell or an open agent that isn't part of the workstream, nothing is closed. Needs you and the panel say why.
- **When it runs:** within a few minutes, also after a restart. An approval that hasn't started after a day lapses. A problem that may pass, such as a checkout that can't be read, is tried 10 times. A close that runs out of time goes on in the next run.
- **What the agent gets** is an answer at once, with `status` and the `decisionId`. `workstreams_show` has the outcome later, in `decisions[].closeRequest`: `waiting_for_owner`, `approved`, `declined`, `closed`, `partly_closed`, `not_closed` or `withdrawn`.
- **Asking again** shows no second question. A request for other checkouts replaces the open one. If you decline, the same request isn't shown again for a day unless a commit or a member changes. An agent can ask for one workstream 3 times an hour.
- **If you close the workstream first,** the question is withdrawn.
- **A host that can't keep your answer** until the plugin has saved it (`ownerApprovals.acknowledge`) can't ask, so the close is refused.

Host checks see no plain terminal, so one that is open in a checkout is closed with it. The question says so.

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

### When a worker is gone

A worker that `scope.startWorker` started and that ends without being stopped is reported once on `scope.changes`, as `scope.worker.ended`. Its `outcome` is always `crashed`: version 1 has no value for a worker that ended for a reason nobody can tell.

- **Proof:** the host reads the session as ended in two background passes in a row, about a minute apart. One reading isn't enough, because a chat reads as ended while it is still closing. Any other answer in between starts over, and so does no answer.
- **How fast:** one to two minutes after the worker ends. Each pass asks about up to 16 workers, so with more it takes longer. A reported worker isn't asked about again.
- **Closing the tab counts.** The host can't tell a closed chat or terminal from a crash. To end the work, stop the run or close the workstream.
- **Never reported:** a worker that was stopped or asked to stop, whose lease was released, or whose scope isn't active, and a session that a person registered.
- **Not noticed:** a chat whose tab is still open, even if its agent crashed or stopped working, because the host reads it as idle. Neither is an agent that sleeps in its terminal, because opening the terminal resumes it, nor a worker on another host or one the host has no launch record of.
- **Can be wrong:** a terminal whose agent the host doesn't recognize twice in a row counts as ended. A one-off scope closes that terminal before its next worker starts.

### When the coordinator or liaison is asleep

An agent asleep in its terminal resumes when you open that terminal, so Workstreams doesn't start another one beside it.

- **Coordinator:** Restart agent starts nothing in an active workstream and says which terminal to open. To replace the coordinator, close that terminal and restart again. In a stopped workstream, Restart agent closes the terminal itself.
- **Liaison:** a sleeping one is kept when you turn the liaison on again after a start whose answer was lost. Turning the liaison off closes its terminal.
- **A terminal the host can't find or close** isn't treated as closed. Turning the liaison off, closing the workstream or restarting then fails and asks you to close it yourself.
- **An older host** doesn't say that an agent is asleep, so there it counts as ended.

## Independent Build & Verification

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json
node --test release.test.mjs
```
