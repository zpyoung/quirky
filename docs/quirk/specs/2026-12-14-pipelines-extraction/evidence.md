# Pipelines Plugin Extraction & Independent Delivery Evidence (#1058)

[Issue #1058](https://github.com/zpyoung/quirky/issues/1058) is a breaking cutover that moves Pipelines, one-off pipeline runs, and pipeline run history completely into the first-party API 2 plugin at `plugins/pipelines/` (`quirky.pipelines`).

## Breaking Upgrade Notes

- **Finish or stop active native runs before upgrading.** Native pipeline runs and one-off runs do not resume after cutover.
- **Export valuable custom YAML definitions before upgrading.** The plugin starts with clean plugin-owned SQLite storage (`pipelines.db`) and plugin-owned YAML files under the profile directory. It does not scan, import, or auto-execute legacy `<workspace>/pipelines/*.yaml` or `history/pipelines.sqlite`.
- **Existing user files remain untouched.** Legacy workspace YAML directories, `history/pipelines.sqlite`, and worktree files are never modified or deleted.
- **Manual import is opt-in and safe.** Use the Library panel's `Validate YAML` action to inspect imported definitions before saving; imported YAML is never auto-executed.

## PR Stack & Architecture

| PR | Branch | Scope | Status |
| --- | --- | --- | --- |
| [#1090](https://github.com/zpyoung/quirky/pull/1090) | `feature/pipelines-sdk-1058` | Generic API 2 SDK & host contracts: `executionSnapshots@1`, `agentUsage@1`, extended `ui.slots@1` | CI green |
| [#1091](https://github.com/zpyoung/quirky/pull/1091) | `feature/pipelines-contracts-1058` | Frozen `quirky.workstreams` scope v1 and `quirky.pipelines` v1 schemas + fault-injectable fake Workstreams provider | CI green |
| [#1093](https://github.com/zpyoung/quirky/pull/1093) | `feature/pipelines-library-history-1058` | `plugins/pipelines/` library, visual/YAML editor, `#1014` revision history/diff/restore, `#1017` run history & cost rollup, 6-locale panel | CI green |
| [#1095](https://github.com/zpyoung/quirky/pull/1095) | `feature/pipelines-engine-oneoffs-1058` | Persisted execution engine, isolated gates (`#1010`, `#1011`, `#1012`, `#1013`), one-off coordinator, CLI/MCP tools | CI green |
| [#1100](https://github.com/zpyoung/quirky/pull/1100) | `feature/pipelines-cutover-1058` | Bundling in `config/plugin-projects.json`, `examples/plugins/run-history` v1 port, native deletion (112+ files, 20 RPCs, 10 CLI commands, 6 SDK surfaces), extraction guard | CI in progress |
| PR 6 | `feature/pipelines-frozen-proof-1058` | Frozen packaged macOS live-dev proof (`packaged-pipelines.spec.ts`), pinned-Git second-host install, UI scoreboard, and evidence record | Active |

## Scenario & Safety Regression Matrix

| Requirement | Verification |
| --- | --- |
| `#1010` Isolated gate checks preserve concurrent worktree edits | `plugins/pipelines/src/engine/pipeline-engine.test.ts` (`sourceChanged` discard, isolated `execution.snapshots@1` check) |
| `#1011` Positive verification evidence per expected member | `plugins/pipelines/src/engine/pipeline-engine.test.ts` (zero/missing/partial members rejected; declared & locked test validation) |
| `#1012` Stale completion rejection across switch/retry/reopen | `plugins/pipelines/src/engine/pipeline-engine.test.ts` (atomic CAS on `runRevision`, `scopeEpoch`, `stageId`, `attempt`, `round`, `operationId`) |
| `#1013` Block reviewer gate on null HEAD / unknown / dirty state | `plugins/pipelines/src/engine/pipeline-engine.test.ts` + `plugins/pipelines/src/gates/reviewer-gate.ts` |
| `#1014` Versioned pipeline definitions, diffs, and restore | `plugins/pipelines/src/library/definition-library.test.ts` + `tests/e2e/packaged-pipelines.spec.ts` |
| `#1017` Run history, redacted diagnostics, and high-water-mark cost rollup | `plugins/pipelines/src/history/run-history.test.ts` (secret redaction, late usage reconciliation, zero double-counting) |
| One-off preflight, restricted lease, all-skipped runs, cleanup | `plugins/pipelines/src/one-off/one-off-coordinator.test.ts` (folder/dirty/live-agent warnings, all-skipped without orchestrator, archive on cleanup) |
| Three-plugin v1 contract compatibility (`quirky.issues` ↔ `quirky.pipelines` ↔ `quirky.workstreams`) | `plugins/pipelines/src/contracts/contracts.test.ts` + PR `#1094` schema match (`definitions.list`, `runs.start`, `operations.get`, `workflows.*`) |
| Native removal & global plugins-off verification | `.github/workflows/chat-workflow-proof.yml` (`removal` job: compiles & tests host with `plugins/` removed and `config/plugin-projects.json = []`, runs `check-workflow-extraction.mjs --built`, verifies plugins off & on) |
| Isolated author pack == bundled distribution SHA-256 | `.github/workflows/plugin-kit.yml` (`kit` job: isolated `npm ci --ignore-scripts && npm test && quirky plugin pack` matches `bundled-plugins.json` contentHash byte-for-byte) |
| Frozen packaged macOS live-dev, broken build rejection, rollback, resume, unlink, and second-host pinned Git install | `tests/e2e/packaged-pipelines.spec.ts` + `.github/workflows/macos-packaged-startup.yml` |

## Packaged macOS Proof & Timings

_Populated automatically from the passing `macos-packaged-startup` CI run (`pipelines-release` artifact) once PR 6 runs on `macos-15`._

| Metric | Value |
| --- | --- |
| Packaged host binary SHA-256 (before = after) | _Pending CI run_ |
| Packaged host app archive SHA-256 (before = after) | _Pending CI run_ |
| Initial bundled/dev revision hash | _Pending CI run_ |
| Live-edited UI + gate policy revision hash | _Pending CI run_ |
| Live reload latency (`reloadMs`) | _Pending CI run_ |
| Syntax error rejected (ready marker & active rev unchanged) | _Pending CI run_ |
| Runtime prepare failure rejected (`failedRevision`) | _Pending CI run_ |
| Rollback → Resume → Unlink verified | _Pending CI run_ |
| Pinned Git release commit on second host | _Pending CI run_ |
| Screenshots (`pipelines-release` artifact) | `pipelines-library.png`, `pipelines-editor.png`, `pipelines-history.png`, `pipelines-reloaded.png` |
