# Workstreams Plugin Extraction & Independent Delivery Evidence (#1059)

[Issue #1059](https://github.com/zpyoung/quirky/issues/1059) is a breaking cutover that moves Workstreams—including home/member lifecycle, multi-repo and remote workspace coordination, orchestrator/liaison management, decisions, standing rules, batches, recovery, archive, and inter-plugin scope/work-start contracts—completely into the first-party API 2 plugin at `plugins/workstreams/` (`quirky.workstreams`).

## Breaking Upgrade Notes

- **Finish active native workstreams before upgrading.** Native workstreams, orchestrators, liaisons, and open decision batches do not resume after cutover.
- **Save important documents and review active agents before upgrading.** The plugin starts with clean plugin-owned SQLite storage (`workstreams.db`) under the profile directory. It does not scan, import, or mutate prior native profile JSON, home folders, documents, worktrees, or logs.
- **Existing user files remain untouched.** Prior home directories, `brief.md`/`plan.md`/`log.md` files, worktrees, and Git branches remain intact on disk.
- **Manual cleanup / recovery.** Stop any leftover agent sessions from pre-upgrade workstreams in the normal workspace view, then archive or remove leftover worktrees manually once you have confirmed no uncommitted changes remain.

## PR Stack & Architecture

| PR                                                   | Branch                                  | Scope                                                                                                                                                                     | Status           |
| ---------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| [#1137](https://github.com/zpyoung/quirky/pull/1137) | `feature/workstreams-sdk-1059`          | Generic API 2 SDK & host contracts: `workspaces@1`, `sessions@1`, `executionLeases@1`, `ownerApprovals@1`, plus unrelated `examples/plugins/workspace-scope-probe`       | Merged to `main` |
| [#1139](https://github.com/zpyoung/quirky/pull/1139) | `feature/workstreams-plugin-core-1059`  | Standalone `plugins/workstreams/` API 2 plugin (SQLite store, lifecycle, coordination, decisions, two-phase close/archive/reopen, 14 v1 providers, 6-locale UI, CLI/MCP) | Merged to `main` |
| [#1140](https://github.com/zpyoung/quirky/pull/1140) | `feature/workstreams-cutover-1059`      | Bundling in `config/plugin-projects.json`, native Workstreams deletion across main/runtime/shared/CLI/preload/renderer/mobile (458 files, -52k LoC), extraction guard     | Pending CI       |
| Pending                                              | `feature/workstreams-frozen-proof-1059` | Frozen packaged macOS live-dev proof (`packaged-workstreams.spec.ts`), pinned-Git second-host install, 3-plugin verification, UI scoreboard, and evidence record          | Pending CI       |

## Scenario & Test Inventory

| Requirement                                                                                                          | Verification                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Generic host capabilities (`workspaces@1`, `sessions@1`, `executionLeases@1`, `ownerApprovals@1`)                    | `src/main/plugins/plugin-workspaces.test.ts` + unrelated `examples/plugins/workspace-scope-probe/test.mjs`                                                                                                                 |
| Lifecycle, home folder/docs, idempotent create, exclusive workspace ownership, remote members, archive search        | `plugins/workstreams/src/tests/workstreams-lifecycle.test.ts`                                                                                                                                                              |
| Orchestrator crash recovery, bounded restarts, liaison fallback/floors, stale leases, dirty/live-session close guard | `plugins/workstreams/src/tests/workstreams-fault-injection.test.ts`                                                                                                                                                        |
| All 14 v1 inter-plugin providers (`scope.*` for `#1058`, `work.*` / `workflows.*` for `#1057`) + graceful degradation | `plugins/workstreams/src/tests/workstreams-providers.test.ts`                                                                                                                                                              |
| Isolated author pack == bundled distribution SHA-256                                                                 | `.github/workflows/plugin-kit.yml` (`kit` job: isolated `npm ci --ignore-scripts && npm test && quirky plugin pack` matches `bundled-plugins.json` contentHash byte-for-byte)                                              |
| Native removal & global plugins-off verification                                                                     | `.github/workflows/chat-workflow-proof.yml` (`removal` job: compiles & tests host with `plugins/` removed and `config/plugin-projects.json = []`, runs `check-workflow-extraction.mjs --built`, verifies plugins off & on) |
| Frozen packaged macOS live-dev (UI + liaison policy), draft retention, broken-build rejection, rollback/unlink, 2nd host | `tests/e2e/packaged-workstreams.spec.ts` + `.github/workflows/macos-packaged-startup.yml`                                                                                                                                  |

## Packaged macOS Proof & Timings

_Populated from the passing `macos-packaged-startup` run on PR 4 (`workstreams-release` artifact)._
