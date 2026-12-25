import type { Context, Registry } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  operationsGetParams,
  runsChangesParams,
  runsGetParams,
  runsListParams,
  runsStartParams,
  workflowsFindParams,
  workflowsStatusParams
} from './contracts/pipelines-exports-v1'
import { operationOutcomeResultV2, runsStartParamsV2 } from './contracts/pipelines-exports-v2'
import { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunStore } from './engine/run-store'
import { createRequestScopePort, ProviderUnavailableError } from './engine/scope-port'
import type { GateExecutionPorts } from './gates/gate-evaluator'
import { exportRunDetailV1, type RunHistoryStore } from './history/run-history'
import type { DefinitionLibrary } from './library/definition-library'
import {
  isOneOffStartPending,
  OneOffCoordinator,
  savedAgentRefusal,
  startInputChanged,
  startRequestDigest
} from './one-off/one-off-coordinator'
import { oneOffLaunchState, UNCONFIRMED_LAUNCH } from './one-off/one-off-launch-state'
import { checkPipelineScopeProject } from './pipeline-project-boundary'
import { registerDefinitionProviders } from './pipeline-definition-providers'
import { sha256Hex, type PipelinesDb } from './store/pipelines-db'

function startOutcome(runs: PipelineRunStore, projectKey: string, operationId: string) {
  const receipt = runs.getReceipt<Record<string, unknown>>(projectKey, operationId, 'oneoff.start')
  const refusedReason = receipt?.result?.status === 'refused' ? receipt.result.reason : null
  // a run whose stage agent was refused is saved and stopped; the refusal is the outcome.
  const reason =
    typeof refusedReason === 'string'
      ? refusedReason
      : savedAgentRefusal(runs, projectKey, operationId)
  if (reason !== null) {
    return { status: 'refused' as const, operationId, reason }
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

/** Adds what version 2 replies say about a committed run: whether its stage agent is confirmed. */
function withLaunch(
  runs: PipelineRunStore,
  projectKey: string,
  outcome: ReturnType<typeof startOutcome>
) {
  if (outcome.status !== 'committed') {
    return outcome
  }
  const run = runs.getRun(projectKey, outcome.reference.runId)
  return operationOutcomeResultV2.parse({
    ...outcome,
    launch: oneOffLaunchState(runs, run) ?? { state: 'saved' }
  })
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
    resumedAt: () => number | null
  }
): void {
  const singleProject = (context: Context, approved: Set<string>): string => {
    const caller = context.invocation
    if (!caller || caller.kind !== 'plugin' || caller.projectKeys.length !== 1) {
      throw new Error('scope_denied')
    }
    return deps.requireProject(approved, caller.projectKeys[0]!)
  }

  registerDefinitionProviders(registry, deps.openContextDb, singleProject)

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

  const pendingStarts = new Map<
    string,
    { digest: string; completion: Promise<ReturnType<typeof startOutcome>> }
  >()

  const readOperation = async (context: Context, rawInput: unknown, version: 1 | 2) => {
    const { operationId } = operationsGetParams.parse(rawInput)
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      if (
        pendingStarts.has(JSON.stringify([projectKey, operationId])) ||
        isOneOffStartPending(projectKey, operationId)
      ) {
        return { status: 'pending', operationId }
      }
      const outcome = startOutcome(opened.runs, projectKey, operationId)
      return version === 1 ? outcome : withLaunch(opened.runs, projectKey, outcome)
    } finally {
      opened.db.close()
    }
  }
  registry.command('provide.operations.get', (context, input) => readOperation(context, input, 1))
  registry.command('provide.operations.get.v2', (context, input) =>
    readOperation(context, input, 2)
  )

  const startRun = async (context: Context, rawInput: unknown, version: 1 | 2) => {
    const first = version === 1 ? runsStartParams.parse(rawInput) : null
    const req = first ?? runsStartParamsV2.parse(rawInput)
    // the reviewed brief can be long and private, so a version 2 refusal keeps only what names it.
    const refusedRequest = first ?? {
      operationId: req.operationId,
      workspace: req.workspace,
      tracker: req.tracker
    }
    const goal = 'prompt' in req ? req.prompt : req.brief
    const opened = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const key = JSON.stringify([projectKey, req.operationId])
      const pipelineId = req.definition?.id ?? 'feature'
      const input = {
        workspaceId: req.workspace,
        pipelineId,
        goal,
        trackerRef: req.tracker
      }
      const changed = {
        status: 'refused' as const,
        operationId: req.operationId,
        reason: 'operation_input_changed'
      }
      const digest = startRequestDigest(input)
      // the shared start answers as version 1 does; launch is read when each caller is answered.
      const reply = async (completion: Promise<ReturnType<typeof startOutcome>>) => {
        const outcome = await completion
        return version === 1 ? outcome : withLaunch(opened.runs, projectKey, outcome)
      }
      const pending = pendingStarts.get(key)
      if (pending) {
        return pending.digest === digest ? await reply(pending.completion) : changed
      }
      const start = async () => {
        if (startInputChanged(opened.runs, projectKey, req.operationId, input, 'requestDigest')) {
          return changed
        }
        const prior = startOutcome(opened.runs, projectKey, req.operationId)
        if (prior.status !== 'missing') {
          return prior
        }
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        const startInput = {
          operationId: req.operationId,
          workspaceId: req.workspace,
          workspaceLabel: req.workspace,
          pipelineId,
          goal,
          startedBy: 'plugin' as const,
          trackerRef: req.tracker,
          expiresAt: req.approval.expiresAt
        }
        const refuse = async (reason: string) => {
          // an earlier attempt may hold the workspace; this throws while that can't be undone.
          await oneOff.abandon(projectKey, startInput)
          opened.runs.saveReceipt(
            projectKey,
            req.operationId,
            'oneoff.start',
            'refused',
            refusedRequest,
            { status: 'refused', code: reason, reason },
            Date.now()
          )
          return { status: 'refused' as const, operationId: req.operationId, reason }
        }
        if (req.approval.expiresAt <= Date.now()) {
          return refuse('approval_expired')
        }
        if (req.definition) {
          const current = opened.library.get(projectKey, req.definition.id)
          if (!current || current.digest !== req.definition.digest) {
            return refuse('definition_mismatch')
          }
        }
        try {
          const started = await oneOff.start(projectKey, startInput)
          if (started.status !== 'started') {
            return {
              status: 'refused' as const,
              operationId: req.operationId,
              reason: started.reason
            }
          }
          return {
            status: 'committed' as const,
            operationId: req.operationId,
            reference: {
              kind: 'pipeline-run' as const,
              runId: started.run.runId,
              scopeId: started.run.scopeId
            }
          }
        } catch (error) {
          if (error instanceof ProviderUnavailableError) {
            return await refuse(error.reason)
          }
          throw error
        }
      }
      const completion = start()
      pendingStarts.set(key, { digest, completion })
      try {
        return await reply(completion)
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
  registry.command('provide.runs.start', (context, input) => startRun(context, input, 1))
  registry.command('provide.runs.start.v2', (context, input) => startRun(context, input, 2))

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
        const run = opened.runs.getRun(projectKey, latest.runId)
        const launch = oneOffLaunchState(opened.runs, run)
        // still pending after a tick tried it, minutes on, is stuck; time Quirky was closed isn't.
        const resumedAt = deps.resumedAt()
        const stuck =
          launch?.state === 'pending' &&
          run &&
          resumedAt !== null &&
          resumedAt - Date.parse(run.updatedAt) > 180_000
        const attention =
          launch?.state === 'unknown' || stuck
            ? UNCONFIRMED_LAUNCH
            : launch?.state === 'refused'
              ? `The stage agent did not start: ${launch.reason}`
              : null
        return { state: 'running', attention }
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
