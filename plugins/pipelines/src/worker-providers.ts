import type { Context, Registry } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  definitionsListParams,
  operationsGetParams,
  runsChangesParams,
  runsGetParams,
  runsListParams,
  runsStartParams,
  workflowsFindParams,
  workflowsStatusParams
} from './contracts/pipelines-exports-v1'
import { runsStartParamsV2 } from './contracts/pipelines-exports-v2'
import { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunStore } from './engine/run-store'
import { createRequestScopePort, ProviderUnavailableError } from './engine/scope-port'
import type { GateExecutionPorts } from './gates/gate-evaluator'
import { exportRunDetailV1, type RunHistoryStore } from './history/run-history'
import type { DefinitionLibrary } from './library/definition-library'
import { OneOffCoordinator } from './one-off/one-off-coordinator'
import { checkPipelineScopeProject } from './pipeline-project-boundary'
import type { RunLaunchContext } from './replay/run-evidence'
import { sha256Hex, type PipelinesDb } from './store/pipelines-db'
import { registerCapturedRecordProviders } from './worker-captured-records'
import { registerLiveRunCommands } from './worker-live-runs'
import { registerReplayProviders } from './worker-replay-providers'

function startOutcome(runs: PipelineRunStore, projectKey: string, operationId: string) {
  const receipt = runs.getReceipt<Record<string, unknown>>(projectKey, operationId, 'oneoff.start')
  const refusedReason = receipt?.result?.status === 'refused' ? receipt.result.reason : null
  if (typeof refusedReason === 'string') {
    // a run whose stage agent was refused is saved and stopped; the refusal is the outcome.
    return { status: 'refused' as const, operationId, reason: refusedReason }
  }
  const applied = runs.getAppliedRun(projectKey, `apply_${sha256Hex(operationId).slice(0, 20)}`)
  if (applied) {
    return {
      status: 'committed' as const,
      operationId,
      reference: { kind: 'pipeline-run' as const, runId: applied.runId, scopeId: applied.scopeId }
    }
  }
  if (!receipt?.result) {
    return { status: 'missing' as const, operationId }
  }
  if (receipt.result.status === 'started' && typeof receipt.result.runId === 'string') {
    const run = runs.getRun(projectKey, receipt.result.runId)
    return {
      status: 'committed' as const,
      operationId,
      reference: {
        kind: 'pipeline-run' as const,
        runId: receipt.result.runId,
        ...(run ? { scopeId: run.scopeId } : {})
      }
    }
  }
  return {
    status: 'refused' as const,
    operationId,
    reason: typeof receipt.result.reason === 'string' ? receipt.result.reason : undefined
  }
}

export type OpenedPluginContext = {
  db: PipelinesDb
  library: DefinitionLibrary
  history: RunHistoryStore
  runs: PipelineRunStore
  approved: Set<string>
}

export function buildExecutionPorts(context: Context): GateExecutionPorts {
  return {
    supportsScopeReads: context.executionSnapshots.supportsScopeReads,
    supportsScopeExecution: context.executionSnapshots.supportsScopeExecution,
    readWorkspaceState: (q) => context.executionSnapshots.readState(q),
    runSnapshot: (req) => context.executionSnapshots.run(req),
    inspectRepository: context.repositoryReviews
      ? (q) => context.repositoryReviews.inspect(q)
      : undefined
  }
}

export function buildRuntimeCoordinators(context: Context, opened: OpenedPluginContext) {
  const scope = createRequestScopePort(context)
  const gates = buildExecutionPorts(context)
  const engine = new PipelineEngine({
    runs: opened.runs,
    library: opened.library,
    scope,
    gates,
    checkScopeProject: (projectKey, snapshot) =>
      checkPipelineScopeProject(context, projectKey, snapshot)
  })
  const oneOff = new OneOffCoordinator({
    runs: opened.runs,
    library: opened.library,
    engine,
    scope,
    gates
  })
  return { scope, gates, engine, oneOff }
}

export function registerProviderCommands(
  registry: Registry,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    requireProject: (approved: Set<string>, projectKey: string) => string
    syncProjectUsage: (
      context: Context,
      history: RunHistoryStore,
      projectKey: string
    ) => Promise<void>
  }
): void {
  const singleProject = (context: Context, approved: Set<string>): string => {
    const caller = context.invocation
    if (!caller || caller.kind !== 'plugin' || caller.projectKeys.length !== 1) {
      throw new Error('scope_denied')
    }
    return deps.requireProject(approved, caller.projectKeys[0]!)
  }
  registerLiveRunCommands(registry, { openContextDb: deps.openContextDb, singleProject })

  registerCapturedRecordProviders(registry, { openContextDb: deps.openContextDb, singleProject })

  registerReplayProviders(registry, { ...deps, singleProject })

  registry.command('provide.definitions.list', async (context, rawInput) => {
    const { cursor, limit } = definitionsListParams.parse(rawInput ?? {})
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const all = opened.library
        .list(projectKey)
        .filter((d) => d.valid && d.definition)
        .map((d) => ({ id: d.id, revision: d.revision, digest: d.digest, title: d.name }))
      const offset = cursor ? all.findIndex((i) => i.id === cursor) + 1 : 0
      const items = all.slice(offset, offset + limit)
      return {
        items,
        cursor: offset + items.length < all.length ? (items.at(-1)?.id ?? null) : null
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.definitions.get', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      return { definition: opened.library.get(singleProject(context, opened.approved), id) }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.definitions.revisions', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      return {
        revisions: opened.library.listRevisions(singleProject(context, opened.approved), id)
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.definitions.proposeEdit', async (context, rawInput) => {
    const { id, rawYaml, expectedRevision } = z
      .strictObject({
        id: z.string().min(1),
        rawYaml: z.string().min(1),
        expectedRevision: z.number().int().positive()
      })
      .parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const current = opened.library.get(projectKey, id)
      if (!current) {
        return { ok: false, code: 'not_found' }
      }
      if (current.revision !== expectedRevision) {
        return { ok: false, code: 'revision_conflict', currentRevision: current.revision }
      }
      const validated = opened.library.validateImportYaml(id, rawYaml)
      return {
        ok: validated.definition !== null && validated.issues.length === 0,
        issues: validated.issues,
        currentRevision: current.revision
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.workflows.catalog', async (context) => {
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      return {
        items: opened.library.list(projectKey).map((d) => ({
          id: d.id,
          valid: d.valid,
          definition: d.definition
        }))
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.runs.list', async (context, rawInput) => {
    const query = runsListParams.parse(rawInput ?? {})
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      await deps.syncProjectUsage(context, opened.history, projectKey)
      return opened.history.listRuns(projectKey, query)
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.runs.get', async (context, rawInput) => {
    const { runId } = runsGetParams.parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      await deps.syncProjectUsage(context, opened.history, projectKey)
      const detail = opened.history.getRunDetail(projectKey, runId)
      if (!detail) {
        throw new Error('not_found')
      }
      return exportRunDetailV1(detail)
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.runs.changes', async (context, rawInput) => {
    const query = runsChangesParams.parse(rawInput ?? {})
    const opened = await deps.openContextDb(context)
    try {
      return opened.history.listRunChanges(singleProject(context, opened.approved), query)
    } finally {
      opened.db.close()
    }
  })

  const pendingStarts = new Map<string, Promise<unknown>>()

  registry.command('provide.operations.get', async (context, rawInput) => {
    const { operationId } = operationsGetParams.parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      if (pendingStarts.has(JSON.stringify([projectKey, operationId]))) {
        return { status: 'pending', operationId }
      }
      return startOutcome(opened.runs, projectKey, operationId)
    } finally {
      opened.db.close()
    }
  })

  const startRun = async (
    context: Context,
    req: z.infer<typeof runsStartParams>,
    launchContext?: RunLaunchContext
  ) => {
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const key = JSON.stringify([projectKey, req.operationId])
      const pending = pendingStarts.get(key)
      if (pending) {
        return await pending
      }
      const start = async () => {
        const prior = startOutcome(opened.runs, projectKey, req.operationId)
        if (prior.status !== 'missing') {
          return prior
        }
        const refuse = (reason: string) => {
          opened.runs.saveReceipt(
            projectKey,
            req.operationId,
            'oneoff.start',
            'refused',
            req,
            { status: 'refused', code: reason, reason },
            Date.now()
          )
          return { status: 'refused' as const, operationId: req.operationId, reason }
        }
        if (req.approval.expiresAt <= Date.now()) {
          return refuse('approval_expired')
        }
        const pipelineId = req.definition?.id ?? 'feature'
        if (req.definition) {
          const current = opened.library.get(projectKey, req.definition.id)
          if (!current || current.digest !== req.definition.digest) {
            return refuse('definition_mismatch')
          }
        }
        try {
          const { oneOff } = buildRuntimeCoordinators(context, opened)
          const started = await oneOff.start(projectKey, {
            operationId: req.operationId,
            workspaceId: req.workspace,
            workspaceLabel: req.workspace,
            pipelineId,
            goal: req.brief,
            startedBy: 'plugin',
            trackerRef: req.tracker,
            launchContext
          })
          if (started.status !== 'started') {
            return { status: 'refused', operationId: req.operationId, reason: started.reason }
          }
          return {
            status: 'committed',
            operationId: req.operationId,
            reference: {
              kind: 'pipeline-run',
              runId: started.run.runId,
              scopeId: started.run.scopeId
            }
          }
        } catch (error) {
          if (error instanceof ProviderUnavailableError) {
            return refuse(error.reason)
          }
          throw error
        }
      }
      const completion = start()
      pendingStarts.set(key, completion)
      try {
        return await completion
      } finally {
        pendingStarts.delete(key)
      }
    } catch {
      return {
        status: 'refused',
        operationId: req.operationId,
        reason: 'start_failed'
      }
    } finally {
      opened.db.close()
    }
  }

  registry.command('provide.runs.start', (context, rawInput) =>
    startRun(context, runsStartParams.parse(rawInput))
  )
  registry.command('provide.v2.runs.start', (context, rawInput) => {
    const { acceptanceCriteria, lineage, requirements, mechanism, ...req } =
      runsStartParamsV2.parse(rawInput)
    return startRun(context, req, { acceptanceCriteria, lineage, requirements, mechanism })
  })

  registry.command('provide.runs.preflight', async (context, rawInput) => {
    const { workspaceId, hostId } = z
      .strictObject({ workspaceId: z.string().min(1), hostId: z.string().optional() })
      .parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const { oneOff } = buildRuntimeCoordinators(context, opened)
      return await oneOff.preflight(projectKey, { workspaceId, hostId })
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.runs.stop', async (context, rawInput) => {
    const { runId } = z.strictObject({ runId: z.string().min(1) }).parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const { oneOff } = buildRuntimeCoordinators(context, opened)
      const stopped = await oneOff.stop(projectKey, runId)
      return { stopped: stopped?.status === 'stopped' }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.workflows.find', async (context, rawInput) => {
    const { stepKey } = workflowsFindParams.parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const receipt = opened.runs.getReceipt<{ runId: string; attempt: number }>(
        projectKey,
        stepKey,
        'workflow.step'
      )
      if (!receipt?.result) {
        return { state: 'none' }
      }
      const run = opened.runs.getRun(projectKey, receipt.result.runId)
      if (!run) {
        return { state: 'none' }
      }
      const resource = {
        kind: 'one-off' as const,
        workstreamId: run.scopeId,
        label: run.pipelineName
      }
      if (run.status === 'running') {
        return { state: 'live', resource, attempt: receipt.result.attempt }
      }
      return {
        state: 'ended',
        resource,
        attempt: receipt.result.attempt,
        status:
          run.status === 'completed'
            ? { state: 'done', prUrl: run.oneOff?.prUrl ?? null }
            : { state: 'failed', reason: run.oneOff?.outcome ?? 'stopped' }
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.workflows.launch', async (context, rawInput) => {
    const req = z
      .object({
        operationId: z.string().min(1),
        brief: z.string().min(1),
        tracker: z.record(z.string(), z.unknown()),
        origin: z.object({ stepKey: z.string().min(1), attempt: z.number().int().positive() }),
        plan: z.object({
          pipelineId: z.string().optional(),
          workspaceId: z.string().optional()
        })
      })
      .parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const { oneOff } = buildRuntimeCoordinators(context, opened)
      const started = await oneOff.start(projectKey, {
        operationId: req.operationId,
        workspaceId: req.plan.workspaceId ?? projectKey,
        workspaceLabel: req.plan.workspaceId ?? projectKey,
        pipelineId: req.plan.pipelineId ?? 'feature',
        goal: req.brief,
        startedBy: 'plugin',
        trackerRef: req.tracker
      })
      if (started.status !== 'started') {
        return { status: 'refused', code: started.code, reason: started.reason }
      }
      opened.runs.saveReceipt(
        projectKey,
        req.origin.stepKey,
        'workflow.step',
        'committed',
        req.origin,
        { runId: started.run.runId, attempt: req.origin.attempt },
        Date.now()
      )
      return {
        status: 'started',
        resource: {
          kind: 'one-off',
          workstreamId: started.run.scopeId,
          label: started.run.pipelineName
        }
      }
    } catch (error) {
      return {
        status: 'refused',
        code: 'provider_unavailable',
        reason: error instanceof ProviderUnavailableError ? error.reason : 'launch_failed'
      }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.workflows.resume', async (_ctx, rawInput) => {
    const { resource } = z
      .object({ resource: workflowsStatusParams.shape.resource })
      .parse(rawInput)
    return { status: 'started', resource }
  })

  registry.command('provide.workflows.status', async (context, rawInput) => {
    const { resource } = workflowsStatusParams.parse(rawInput)
    if (resource.kind !== 'one-off' && resource.kind !== 'workstream') {
      return { state: 'gone' }
    }
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const runs = opened.history.listRuns(projectKey, { scopeId: resource.workstreamId, limit: 1 })
      const latest = runs.runs[0]
      if (!latest) {
        return { state: 'gone' }
      }
      if (latest.status === 'running') {
        return { state: 'running', attention: null }
      }
      if (latest.status === 'completed') {
        return { state: 'done', prUrl: null }
      }
      return { state: 'failed', reason: 'stopped' }
    } finally {
      opened.db.close()
    }
  })
}
