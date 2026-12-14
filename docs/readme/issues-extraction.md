# Issues extraction checks

Use a disposable profile until cutover. The [owner instructions](../../plugins/issues/README.md)
cover preview, empty setup, interruption, restoration, project grants and CLI examples.
These checks use the native behavior at `b951a7f74c` as a baseline. Recheck the live RPC
catalog on main before deleting its implementation.

## Behavior inventory

The left column names the old entry points for comparison. The right columns name the
plugin's operations and the fixtures that exercise them. The worker uses dots in command
names. CLI and MCP tool names replace each dot with an underscore. Internal and owner-only
actions stay out of that catalog.

| Native entry points                                                                        | Replacement and expected behavior                                                                                                                                                       | Fixtures                                                                                                                  |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `issues.list`, `issues.get`, `issues.summary`                                              | `list`, `show`, `summary`, paged panel inbox. Sibling and deleted worktrees share IDs. Groups include only granted members.                                                             | `issues-scope.test.ts`, `issues-service.test.ts`, `release.test.mjs`                                                      |
| `issues.create`, `issues.update`                                                           | `create`, `update`. One transaction allocates numbers, records the actor and checks duplicate and edit conflicts.                                                                       | `issues-service.test.ts`, `issue-tools.spec.ts`                                                                           |
| `issues.comment`, `issues.relate`, `issues.link`                                           | `comment`, `relate`, `link`. Preserve direction, duplicate cancellation and work references. Read the result on a second client.                                                        | `issues-service.test.ts`, `paired-issues.spec.ts`                                                                         |
| `issues.claim`, `issues.reserveStart`, `issues.releaseStart`, `issues.startWork`           | `claim`, versioned reserve, commit and release requests, owner start plan and approval. Reconcile missing replies with the same operation ID.                                           | `issues-claim.test.ts`, `import-holds.test.ts`, `release.test.mjs`, `paired-issues.spec.ts`                               |
| `issues.triage`, `issues.triageSeen`, `issues.undo`                                        | `triage`, `seen`, `undo`. Stale items, agent changes and reversal of an eligible activity.                                                                                              | `issues-service.test.ts`, `issues-plugin.spec.ts`, `paired-issues.spec.ts`                                                |
| `issues.settings.get/set`, `issues.labels.list/set`                                        | `settings`, owner `configure`, `labels`, `label.set`. Keep prefix aliases and label assignments.                                                                                        | `issues-service.test.ts`, `issues-scope.test.ts`, `import.test.mjs`                                                       |
| `issues.views.list/save/delete`                                                            | `views`, `view.save`, `view.delete`. Validate saved filters and enforce ownership.                                                                                                      | `issues-service.test.ts`, `issues-scope.test.ts`                                                                          |
| `issues.decisions.list/get/create/update`                                                  | `decisions`, `decision.show`, `decision.create`, `decision.update`. Preserve related issues and supersession.                                                                           | `issues-service.test.ts`, `paired-issues.spec.ts`                                                                         |
| Rule list, get, validate, save, review, enable, reorder, archive, restore and restore file | Panel Workflows and `workflow.*` commands. Preserve trusted revisions, proposed YAML and diagnostics.                                                                                   | `workflow-yaml.test.ts`, `workflow-file-store.test.ts`, `workflow-revisions.test.ts`, `issues-plugin.spec.ts`             |
| Matches, preview, test and trigger processing                                              | `workflow.matches`, `workflow.preview`, `workflow.test` and leased automation jobs. Commit the change log with the issue.                                                               | `workflow-dry-run.test.ts`, `workflow-detection.test.ts`, `workflow-tick.test.ts`                                         |
| Run list, get, start, approve, dismiss, release, continue, retry and cancel                | Runs panel and `workflow.runs.*`. Keep step identities, holds, branch checks and pinned plans.                                                                                          | `workflow-run-engine.test.ts`, `workflow-holds.test.ts`, `workflow-branch-guard.test.ts`, `workflow-plan-pinning.test.ts` |
| Consult debate save                                                                        | `consultExports@1`. Choose the plugin and review four fields on desktop or phone. The chat owner checks the selected project, grant and tab fence. Retries reuse the same operation ID. | `consult-issue-export.spec.ts`, `MobileNativeChatConsultRows.test.tsx`, `debate-runner.test.ts`, `release.test.mjs`       |
| PR auto-linking and Follow-ups                                                             | Scoped observations and versioned draft, outcome and link requests. Approve a draft once from the owner.                                                                                | `pr-issue-linking.test.ts`, `plugin-project-scopes.test.ts`, `plugin-follow-up-review.spec.ts`                            |
| Startup, conversion and restart                                                            | Run the separate owner setup. Preserve receipts, historical IDs and unfinished work without replay. Restart with the source moved away.                                                 | `import.test.mjs`, `import-holds.test.ts`, `packaged-issues.spec.ts`                                                      |

Find the domain fixtures in `plugins/issues/src/`, workflow fixtures in its `workflows/`
directory and import and release fixtures in `plugins/issues/`. Host contract fixtures
live in `src/main/plugins/`. Electron specs are in `tests/e2e/`.

## Evidence on GitHub Actions

- [Synthetic migration and restart](https://github.com/zpyoung/quirky/actions/runs/49293299814)
  measured 10,000 issues and 100,000 activity rows across ten projects, eight detached.
  Preview took 2,401 ms and publication took 2,348 ms. The history read and restart took
  186 ms. The fixture moved the source out of reach. Timings describe this runner only.
- [Linux development and isolated installation](https://github.com/zpyoung/quirky/actions/runs/49304354496)
  exercised a visible change, changed triage, draft preservation, a rejected revision,
  rollback, unlink and pinned Git installation. The watcher reloaded in 827 ms.
  [Screenshots](https://github.com/zpyoung/quirky/actions/runs/49304354496/artifacts/16762615190)
  include the owner receipt. This run followed a timeout on a decision save at the same commit.
- [Paired devices and Follow-ups](https://github.com/zpyoung/quirky/actions/runs/49304995484)
  used an encrypted phone connection and a separate remote Electron client. The remote
  desktop reconnected after a restart and cleared the issue after revocation.
- [Compiled CLI and MCP](https://github.com/zpyoung/quirky/actions/runs/49306262037)
  started the CLI and an MCP stdio client in separate processes. Both saw the same catalog,
  rejected stale or invalid edits and lost tracker access after disablement. The generic
  plugin protocol remained reachable in recovery mode. This checks plugin access only.

## Cutover conditions

Before turning off the last native consumers, exercise Issues with the releases from
#1058 and #1059 on the same host. Repeat with each provider disabled. Verify one
external operation and one resulting link after an interrupted reply. Fixture providers
cannot establish this property for the shipping plugins.

Check remaining Avatar, bot, tracker and notification entry points against the
live product. Verify workflow settings, localized text and shortcuts. Then remove the
native readers, writers, startup conversion, permission paths, commands and UI together.
Preserve independent third-party trackers and unrelated Ledger behavior. Compare the
built catalogs and rendered navigation with the package present, removed from the source
tree and distribution list, and with the plugin system disabled. In the last two cases
no local tracker UI, tools, routes, background work or database access may remain.
