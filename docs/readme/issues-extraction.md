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

## Packaged macOS rehearsal

[Packaged startup](https://github.com/zpyoung/quirky/actions/runs/49387304775) and
[14 hidden Electron tests](https://github.com/zpyoung/quirky/actions/runs/49387405640)
used integration revision [`67faf98214de`](https://github.com/zpyoung/quirky/commit/67faf98214de8392818cbf442d122d347f6a4273).
This was a pre-cutover build. The macOS job ran `packaged-issues.spec.ts` against
version `2026.1214.0`. The [report and screenshots](https://github.com/zpyoung/quirky/actions/runs/49387304775/artifacts/16808337103)
include the receipt, imported history, changed triage, retained draft, stale edit review
and workflow editor.

| Artifact                                         | SHA-256 or Git revision                                            |
| ------------------------------------------------ | ------------------------------------------------------------------ |
| macOS executable                                 | `8eda8a41366edf93879b2fcf47c5108d9a4f45e2f62f9c8a9c7f1c73aeaa2e3b` |
| Application archive                              | `f2ab2e728f66393de88ce82a0df6d1b80e28e1d270116a0f57c20b944cf90808` |
| Source snapshot                                  | `45379af3c2e4fdc223f8efa2c01a27d4d13fa1d0b898194d681b902c05da654c` |
| Linked, restored and independently packed plugin | `076042207772e5c72793e503a5239808f19fd4f32b916663c4c441c6eb36a696` |
| Changed tracker                                  | `8a1efdbb4d2a4db19ceff900459cb7e9679cbd56281453d1986c9b646762ad97` |
| Rejected build                                   | `6163e894bfe7bf66bc7c851a35297291e10db0b24800085f233ad35842e5a8bf` |
| Packed Git fixture on the second host            | `012431f214b84e464f79fc9bf472c01600c86bb6`                         |

The v1 fixture had three metadata rows, one project, one issue, one activity
entry and 40 decisions. All other table counts were zero. The test moved the old
directory away and compared the retry receipt. It kept ARC-41 at revision 7 with
its original comment. The next issue was ARC-42. Changing the stale cutoff and
refresh button took 1,631 ms from editing the files to observing the new button and
the retained comment draft. The broken build left the changed tracker running.
Rollback restored the original triage result. Unlink removed the frame. The
executable and application archive hashes were unchanged throughout.

An independent checkout packed to the same hash. A second host installed it from a
disposable Git repository pinned to the fixture commit above, rejected a different
folder, created ARC-42 and read both issues after restart. That pin identifies test
data. Use a reviewed release commit for an installation.

The [companion screenshots](https://github.com/zpyoung/quirky/actions/runs/49387405640/artifacts/16807952102)
cover these additional paths.

| Path                   | What the test checks                                                                                                  | Spec in `tests/e2e/`                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Editing and navigation | Board moves, cancellation reason, stale edits, translated labels, shortcuts and draft retention                       | `issues-board.spec.ts`, `issues-plugin.spec.ts`, `plugin-panel-shortcuts.spec.ts`             |
| Provider boundaries    | Reviewed Consult export, a Follow-ups proposal, cancellation and an uncertain Pipeline start using a fixture provider | `consult-issue-export.spec.ts`, `plugin-follow-up-review.spec.ts`, `issue-work-start.spec.ts` |
| Paired clients         | Encrypted calls, owner-only actions, reconnect and revocation. The phone uses the WebView test harness.               | `paired-issues.spec.ts`                                                                       |
| Agent and CLI          | Shared CLI and MCP catalog, scoped edits and rejection of retired CLI aliases                                         | `issue-tools.spec.ts`                                                                         |
| Retired navigation     | Obsolete Ledger selections and the file explorer with plugins disabled                                                | `retired-ledger-navigation.spec.ts`                                                           |

## Cutover conditions

Before turning off the last native consumers, exercise Issues with the releases from
#1058 and #1059 on the same host. Repeat with each provider disabled. Verify one
external operation and one resulting link after an interrupted reply. Fixture providers
cannot establish this property for the shipping plugins.

Check remaining Avatar, bot, tracker and notification entry points against the
live product. Verify workflow settings, localized text and shortcuts. Then remove the
remaining native readers, writers, permission paths, commands and UI together.
Preserve independent third-party trackers and unrelated Ledger behavior. Compare the
built catalogs and rendered navigation with the package present, removed from the source
tree and distribution list, and with the plugin system disabled. In the last two cases
no local tracker UI, tools, routes, background work or database access may remain.
