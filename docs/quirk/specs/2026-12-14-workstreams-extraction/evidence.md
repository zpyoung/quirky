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
| [#1140](https://github.com/zpyoung/quirky/pull/1140) | `feature/workstreams-cutover-1059`      | Bundling in `config/plugin-projects.json`, native Workstreams deletion across main/runtime/shared/CLI/preload/renderer/mobile (458 files, -52k LoC), extraction guard     | Merged to `main` ([PR checks](https://github.com/zpyoung/quirky/actions/runs/49440040590), [removal](https://github.com/zpyoung/quirky/actions/runs/49440040424), [packaged-startup](https://github.com/zpyoung/quirky/actions/runs/49440040466)) |
| [#1141](https://github.com/zpyoung/quirky/pull/1141) | `feature/workstreams-frozen-proof-1059` | Frozen packaged macOS live-dev proof (`packaged-workstreams.spec.ts`), pinned-Git second-host install, 3-plugin verification, UI scoreboard, and evidence record          | CI green ([macos-packaged-startup](https://github.com/zpyoung/quirky/actions/runs/49444910104), [kit](https://github.com/zpyoung/quirky/actions/runs/49444909998))                                                                                  |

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

Recorded from passing `macos-packaged-startup` run [`49444910104`](https://github.com/zpyoung/quirky/actions/runs/49444910104) (`macos-15`, arm64, Quirky `2026.1214.1`, source SHA `6612513c7a2c1dd326e06255fa2f64c5c3fa3b0c`, artifact `workstreams-release`).

| Metric                                                                            | Value                                                                                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Packaged host binary SHA-256 (before = after)                                     | `71b254a446e8bd413b0a9c5934e1a17e9b9b900ec30423fb52098950484315b1`                                            |
| Packaged host app archive SHA-256 (before = after)                                | `e86ee9cf86b524e21cc6edef96502900243509c4878a044aefe703bb441e8817`                                            |
| Initial bundled/dev revision hash                                                 | `2ae7ca21c3124d484a7c9a37bc4867c599df0e7cb1d4d6b39667933c3833ddc9`                                            |
| Live-edited dashboard UI + liaison policy revision hash (`releaseHash`)           | `70679af87a2b3c6e4bda2626cc2c1067bbe71d3cff465c62e0e18070c00fb45e`                                            |
| Live reload latency (`reloadMs`)                                                  | `594 ms`                                                                                                      |
| Unsent task draft + active workstream state preserved across hot reload           | `true`                                                                                                        |
| Liaison routing policy updated live (`LIAISON_ROUTING_POLICY`)                    | `true`                                                                                                        |
| Syntax error rejected (ready marker & active rev unchanged)                       | `true`                                                                                                        |
| Runtime prepare failure rejected (`failedRevision`)                               | `94d0e56d4f550b5d7ccb71eb68be36793fdd83a328a5a6c922d643279a74751a`                                            |
| Rollback → Resume → Unlink verified (no duplicate jobs)                           | `2ae7ca21...` → `70679af8...` → unlinked (`true`)                                                             |
| Pinned Git release commit installed on second host (and persisted across restart) | `4c88fbfa7ddd486d62ff6c16bb57c0fe8b672f1a`                                                                    |
| Screenshots (`workstreams-release` artifact)                                      | `workstreams-dashboard.png`, `workstreams-decisions.png`, `workstreams-archive.png`, `workstreams-reloaded.png` |
