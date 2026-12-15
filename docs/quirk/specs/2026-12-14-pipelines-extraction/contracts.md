# Pipelines Extraction Contracts & Deletion Ownership Ledger (#1058 / #1059)

## Frozen Inter-Plugin Contracts (v1)

### 1. `quirky.workstreams` Exports Consumed by `quirky.pipelines`
Declared in `plugins/pipelines/src/contracts/workstreams-scope-v1.ts`:
- `scope.get` (v1) — Authorized scope snapshot (`scopeId`, `owner`, `active`, `restricted`, `lifecycleEpoch`, `membershipRevision`, `members`, `capabilities`).
- `scope.changes` (v1) — Resumable event cursor delivering `scope.closed`, `scope.reopened`, `scope.member.changed`, `scope.member.removed`, `scope.decision.settled`, `scope.worker.ended`, `scope.worker.waiting`, `scope.orchestrator.unresponsive`.
- `scope.acquire` (v1) — Atomically acquires a fenced lease on an active scope (`attach`) or creates an exclusive temporary restricted single-member scope on an existing workspace (`restricted-one-off`).
- `scope.release` (v1) — Idempotent lease release; never deletes an attached workspace; marks restricted one-off scopes inactive and non-reopenable.
- `scope.startWorker` (v1) — Fenced worker launch validated against lease, epoch, membership revision, worker cap, and restricted-scope membership.
- `scope.report` (v1) — Fenced milestone/signal recording with optional liaison mirroring.
- `scope.requestDecision` (v1) — Fenced decision filing with `required-stage` or `advisory` floor and opaque `correlationId`.

### 2. `quirky.pipelines` Exports Provided to Sibling Plugins
Declared in `plugins/pipelines/src/contracts/pipelines-exports-v1.ts`:
- **Consumed by `quirky.issues` (#1057):** `definitions.list`, `runs.start`, `operations.get`, `workflows.catalog`, `workflows.find`, `workflows.launch`, `workflows.resume`, `workflows.status` (matched byte-for-byte against `plugins/issues/src/work-intents.ts` and `plugins/issues/src/workflows/workflow-providers.ts`).
- **Consumed by Run History / Workstreams / Avatar (#1015):** `definitions.get`, `definitions.revisions`, `definitions.proposeEdit`, `runs.preflight`, `runs.stop`, `runs.list`, `runs.get`, `runs.changes`.

## Shared `fork-workstreams` Deletion Ownership Ledger (Coordinated Cutover)

| Surface | Owner | Deletion / Migration Action |
| --- | --- | --- |
| `src/main/fork-workstreams/pipeline-*.ts`, `workstream-pipelines*.ts`, `workstream-one-off-*.ts` | #1058 (Pipelines) | Delete all 44 dedicated files; zero legacy readers. |
| `src/shared/fork-workstreams/pipeline-*.ts`, `workstream-pipeline-*.ts`, `one-off-*.ts` | #1058 (Pipelines) | Delete all 18 dedicated files. |
| `src/main/runtime/rpc/methods/fork-workstreams/{pipelines,one-off-runs}.ts` + 20 RPC methods | #1058 (Pipelines) | Delete methods, schemas, preload bridge, and generated RPC catalog entries. |
| `src/cli/fork-workstreams/{pipeline-specs,pipeline-handlers,stage-handlers}.ts` + 10 CLI verbs | #1058 (Pipelines) | Delete native `quirky pipeline *` and `quirky workstream stage *` verbs; replace with plugin tools/commands. |
| `src/main/plugins/plugin-pipeline-runs.ts`, `ctx.pipelines.runs`, `pipelines:read`, `pipeline.run.changed`, `pipelines.runs@1` | #1058 (Pipelines) | Retire host pipeline APIs; port `examples/plugins/run-history` to `quirky.pipelines` v1 exports. |
| `src/renderer/` pipeline settings, editors, dialogs, cards, sheets, 24 locale files + `mobile/` one-off/stage views + `pipelineTierOverrides` global setting | #1058 (Pipelines) | Delete native UI/settings; serve through `plugins/pipelines/` panels and `ui.slots@1`. |
| `workstream-schema.ts`, `workstream-types.ts` (`pipelineRun`, `pipelineHistory`, `oneOff`), `workstream-record-book.ts`, `workstream-service.ts`, `workstream-lifecycle.ts`, `workstream-decisions.ts`, `workstream-authorship.ts`, `workstream-supervisor.ts`, `workstream-boundary-gate.ts` (`assertOneOffWorkerStartAllowed`), `orchestrator-preamble.ts`, `liaison-preamble.ts` | Coordinated (#1058 + #1059) | Strip pipeline/one-off fields and hooks in the coordinated cutover release so two active engines never ship together. |
| `config/scripts/check-workflow-extraction.mjs` | #1058 (Pipelines) | Extend source and `--built` guards to reject native pipeline/one-off/run-history symbols outside `plugins/pipelines/`. |
