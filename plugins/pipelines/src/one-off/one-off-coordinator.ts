import { canonicalEffectInput } from '@quirky/plugin-sdk/effect-receipts'
import { z } from 'zod'
import { pipelineNeedsGit } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import type { DefinitionLibrary } from '../library/definition-library'
import type { RunLaunchContext } from '../replay/run-evidence'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineEngine } from '../engine/pipeline-engine'
import type { OneOffMetadata, PipelineRunRecord } from '../engine/run-state'
import { pipelineRunId, type PipelineRunStore } from '../engine/run-store'
import { ProviderUnavailableError, type WorkstreamsScopePort } from '../engine/scope-port'
import type { SkipFacts } from '../engine/skip-evaluator'
import { launchOneOffStageAgent, oneOffBriefsFit } from './one-off-stage-launch'

const START_INTENT = 'oneoff.start.intent'
// the scope contract's limit on a goal; the run and its brief keep the whole text.
const SCOPE_GOAL_LIMIT = 2000

type OneOffStartInput = {
  operationId: string
  workspaceId: string
  hostId?: string
  workspaceLabel: string
  pipelineId: string
  startStageId?: string
  defaultAgent?: OneOffMetadata['defaultAgent']
  goal: string
  startedBy: 'user' | 'agent' | 'plugin'
  trackerRef?: Record<string, unknown> | null
  launchContext?: RunLaunchContext
  skipFacts?: SkipFacts
  /** When the caller's approval ends, after which it can no longer send this start. */
  expiresAt?: number
}

type OneOffStartResult =
  | { status: 'started'; run: PipelineRunRecord }
  | { status: 'refused'; code: string; reason: string }

type StartRequest = Pick<
  OneOffStartInput,
  | 'workspaceId'
  | 'hostId'
  | 'pipelineId'
  | 'goal'
  | 'trackerRef'
  | 'launchContext'
  | 'startStageId'
  | 'defaultAgent'
>

/**
 * `requestDigest` leaves the pipeline out: `runs.start` resolves a default, and a changed
 * definition under one ID still returns the run it started.
 */
function startDigests(input: StartRequest): { inputDigest: string; requestDigest: string } {
  const request = {
    workspaceId: input.workspaceId,
    hostId: input.hostId ?? 'local',
    goal: input.goal,
    trackerRef: input.trackerRef ?? null,
    launchContext: input.launchContext ?? {},
    ...(input.startStageId ? { startStageId: input.startStageId } : {}),
    ...(input.defaultAgent ? { defaultAgent: input.defaultAgent } : {})
  }
  return {
    inputDigest: sha256Hex(canonicalEffectInput({ ...request, pipelineId: input.pipelineId })),
    requestDigest: sha256Hex(canonicalEffectInput(request))
  }
}

export function startRequestDigest(input: StartRequest): string {
  return startDigests(input).requestDigest
}

const savedStart = z.object({ inputDigest: z.string(), requestDigest: z.string() })
const expiredStart = z.object({
  expiresAt: z.number(),
  request: z.object({
    workspaceId: z.string(),
    hostId: z.string(),
    workspaceLabel: z.string(),
    prompt: z.string()
  })
})
const agentRefusal = z.object({
  code: z.literal('one_off_stage_agent_refused'),
  reason: z.string()
})

/** What a start asks Workstreams to hold; `prompt` is so named for settling to drop it. */
type HeldWorkspace = z.infer<typeof expiredStart>['request']

function heldWorkspace(input: OneOffStartInput): HeldWorkspace {
  return {
    workspaceId: input.workspaceId,
    hostId: input.hostId ?? 'local',
    workspaceLabel: input.workspaceLabel,
    prompt: (input.goal || String(input.trackerRef?.id ?? 'tracker')).slice(0, SCOPE_GOAL_LIMIT)
  }
}

/** A refused first agent is saved before its run is stopped, so cleanup can't lose the reason. */
export function savedAgentRefusal(
  runs: PipelineRunStore,
  projectKey: string,
  operationId: string
): string | null {
  const saved = runs.readEffect(projectKey, operationId, START_INTENT)
  const refusal = agentRefusal.safeParse(saved?.result)
  return refusal.success ? refusal.data.reason : null
}

/** Whether this operation ID was saved with other input. Older rows saved none and replay. */
export function startInputChanged(
  runs: PipelineRunStore,
  projectKey: string,
  operationId: string,
  input: StartRequest,
  compare: 'inputDigest' | 'requestDigest'
): boolean {
  const saved = runs.readEffect(projectKey, operationId, START_INTENT)
  return saved !== null && savedStart.parse(saved.payload)[compare] !== startDigests(input)[compare]
}

const CHANGED_START = {
  status: 'refused',
  code: 'operation_input_changed',
  reason: 'This start was already sent with different input.'
} as const

// module-level because every command builds its own coordinator.
const startsInFlight = new Map<string, { digest: string; result: Promise<OneOffStartResult> }>()

export function isOneOffStartPending(projectKey: string, operationId: string): boolean {
  return startsInFlight.has(JSON.stringify([projectKey, operationId]))
}

export type OneOffPreflightResult = {
  activeRunId: string | null
  workspaceKind: 'git' | 'folder' | 'unavailable'
  dirtyFiles: string[]
  liveAgentSessions: number
  warnings: string[]
  pipelines: {
    id: string
    name: string
    revision: number
    digest: string
    available: boolean
    blockedReason: 'invalid' | 'needs-git' | null
  }[]
}

export class OneOffCoordinator {
  private readonly nowMs: () => number

  constructor(
    private readonly deps: {
      runs: PipelineRunStore
      library: DefinitionLibrary
      engine: PipelineEngine
      scope: WorkstreamsScopePort
      gates: GateExecutionPorts
      nowMs?: () => number
    }
  ) {
    this.nowMs = deps.nowMs ?? Date.now
  }

  /** Evaluates dirty files, active sessions, active one-offs, and folder-workspace blocks. */
  async preflight(
    projectKey: string,
    input: { workspaceId: string; hostId?: string }
  ): Promise<OneOffPreflightResult> {
    const active = this.deps.runs.getActiveOneOffByWorkspace(projectKey, input.workspaceId)
    const state = await this.deps.gates.readWorkspaceState({
      projectKey,
      workspaceId: input.workspaceId,
      hostId: input.hostId
    })
    const workspaceKind =
      state.state === 'git' ? 'git' : state.state === 'folder' ? 'folder' : 'unavailable'
    const dirtyFiles = state.state === 'git' ? state.dirtyPaths : []
    const liveAgentSessions = state.state === 'unavailable' ? 0 : state.activeSessions
    const warnings: string[] = []
    if (dirtyFiles.length > 0) {
      warnings.push(`Workspace has ${dirtyFiles.length} uncommitted file(s).`)
    }
    if (liveAgentSessions > 0) {
      warnings.push(`${liveAgentSessions} live agent session(s) are active in this workspace.`)
    }

    const pipelines = this.deps.library.list(projectKey).map((entry) => {
      if (!entry.valid || !entry.definition) {
        return {
          id: entry.id,
          name: entry.name,
          revision: entry.revision,
          digest: entry.digest,
          available: false,
          blockedReason: 'invalid' as const
        }
      }
      if (workspaceKind === 'folder' && pipelineNeedsGit(entry.definition)) {
        return {
          id: entry.id,
          name: entry.name,
          revision: entry.revision,
          digest: entry.digest,
          available: false,
          blockedReason: 'needs-git' as const
        }
      }
      return {
        id: entry.id,
        name: entry.name,
        revision: entry.revision,
        digest: entry.digest,
        available: true,
        blockedReason: null
      }
    })

    return {
      activeRunId: active?.runId ?? null,
      workspaceKind,
      dirtyFiles,
      liveAgentSessions,
      warnings,
      pipelines
    }
  }

  /**
   * Acquires an exclusive restricted scope, applies the pinned definition, starts an agent on
   * its first open stage, and rolls back cleanly without touching user work on any startup failure.
   * Every surface that asks for one operation at once shares the same start.
   */
  async start(projectKey: string, input: OneOffStartInput): Promise<OneOffStartResult> {
    const key = JSON.stringify([projectKey, input.operationId])
    const { inputDigest } = startDigests(input)
    const running = startsInFlight.get(key)
    if (running) {
      return running.digest === inputDigest ? running.result : CHANGED_START
    }
    // not written to `oneoff.start`, which keeps the original outcome.
    if (startInputChanged(this.deps.runs, projectKey, input.operationId, input, 'inputDigest')) {
      return CHANGED_START
    }
    const result = this.startOnce(projectKey, input).finally(() => startsInFlight.delete(key))
    startsInFlight.set(key, { digest: inputDigest, result })
    return result
  }

  private async startOnce(projectKey: string, input: OneOffStartInput): Promise<OneOffStartResult> {
    const prior = this.deps.runs.getReceipt<
      { status: 'started'; runId: string } | { status: 'refused'; code: string; reason: string }
    >(projectKey, input.operationId, 'oneoff.start')
    if (prior?.result) {
      if (prior.result.status === 'refused') {
        return prior.result
      }
      const existing = this.deps.runs.getRun(projectKey, prior.result.runId)
      if (existing) {
        return { status: 'started', run: existing }
      }
    }

    const applyOperationId = `apply_${sha256Hex(input.operationId).slice(0, 20)}`
    const appliedRun = this.deps.runs.getAppliedRun(projectKey, applyOperationId)
    const refusedAgent = savedAgentRefusal(this.deps.runs, projectKey, input.operationId)
    if (refusedAgent) {
      if (appliedRun) {
        await this.deps.engine.stopRun(projectKey, appliedRun.runId, 'stopped')
      }
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_stage_agent_refused',
        refusedAgent
      )
    }
    if (appliedRun) {
      return this.recordStarted(projectKey, input.operationId, appliedRun)
    }

    const refuse = async (code: string, reason: string) => {
      await this.abandonStart(projectKey, input.operationId, heldWorkspace(input))
      return this.recordRefusal(projectKey, input.operationId, code, reason)
    }
    if (!input.goal.trim() && !input.trackerRef) {
      return refuse('one_off_goal_required', 'A goal or tracker reference is required.')
    }
    const existingActive = this.deps.runs.getActiveOneOffByWorkspace(projectKey, input.workspaceId)
    if (existingActive) {
      return refuse('one_off_run_active', 'Workspace already has an active one-off run.')
    }
    const def = this.deps.library.get(projectKey, input.pipelineId)
    if (!def || !def.valid || !def.definition || def.archivedAt !== null) {
      return refuse(
        'one_off_pipeline_unavailable',
        'Pipeline definition is invalid or unavailable.'
      )
    }
    if (input.startStageId && !def.definition.stages.some(({ id }) => id === input.startStageId)) {
      return refuse('unknown_start_stage', 'The selected start stage no longer exists.')
    }
    if (input.workspaceId.startsWith('folder:') && pipelineNeedsGit(def.definition)) {
      return refuse('one_off_pipeline_unavailable', 'Selected pipeline requires a Git workspace.')
    }

    const hostId = input.hostId ?? 'local'
    const brief = {
      runId: pipelineRunId(projectKey, input.workspaceId, input.operationId),
      projectKey,
      pipelineName: def.name,
      oneOff: { goal: input.goal, workspaceId: input.workspaceId, launchFence: true as const }
    }
    if (!oneOffBriefsFit(brief, def.definition.stages)) {
      return refuse(
        'one_off_goal_too_long',
        'The goal and stage instructions are too long for one agent brief. Shorten the goal and start again.'
      )
    }
    const interrupted = this.isStartUnsettled(projectKey, input.operationId)
    const workspace = heldWorkspace(input)
    this.deps.runs.beginEffect(projectKey, input.operationId, START_INTENT, {
      v: 1,
      ...startDigests(input),
      expiresAt: input.expiresAt,
      request: workspace
    })
    let acquired: Awaited<ReturnType<WorkstreamsScopePort['acquire']>>
    try {
      acquired = await this.acquire(projectKey, input.operationId, workspace)
    } catch (error) {
      // a first request that never reached Workstreams took nothing, so there is nothing to give back.
      if (!interrupted && error instanceof ProviderUnavailableError) {
        this.settleIntent(projectKey, input.operationId, 'failed', { code: error.reason })
      }
      throw error
    }
    if (acquired.status !== 'acquired') {
      return this.recordRefusal(projectKey, input.operationId, acquired.code, acquired.reason)
    }

    let run: PipelineRunRecord
    try {
      run = await this.deps.engine.apply(projectKey, {
        scopeId: acquired.snapshot.scopeId,
        pipelineId: input.pipelineId,
        // the version checked above, whatever is saved while the workspace is taken.
        definition: def,
        operationId: applyOperationId,
        startStageId: input.startStageId,
        skipFacts: input.skipFacts,
        launchContext: input.launchContext,
        oneOff: {
          workspaceId: input.workspaceId,
          ...(input.defaultAgent ? { defaultAgent: input.defaultAgent } : {}),
          hostId,
          workspaceLabel: input.workspaceLabel,
          goal: input.goal,
          startedBy: input.startedBy,
          outcome: null,
          prUrl: null,
          trackerRef: input.trackerRef ?? null,
          launchFence: true
        },
        preAcquired: { snapshot: acquired.snapshot, lease: acquired.lease }
      })
    } catch (error) {
      const saved = this.deps.runs.getRun(
        projectKey,
        pipelineRunId(projectKey, acquired.snapshot.scopeId, applyOperationId)
      )
      if (!saved) {
        if (!(await this.release(projectKey, input.operationId, acquired.lease))) {
          throw error
        }
        return this.recordRefusal(
          projectKey,
          input.operationId,
          'one_off_start_failed',
          'Pipeline did not start. Try again.'
        )
      }
      run = saved
    }
    const memberKey = acquired.snapshot.members[0]?.memberKey
    const launch = memberKey ? await launchOneOffStageAgent(this.deps.engine, run, memberKey) : null
    if (launch?.status === 'refused') {
      this.settleIntent(projectKey, input.operationId, 'failed', {
        code: 'one_off_stage_agent_refused',
        reason: launch.reason
      })
      await this.deps.engine.stopRun(projectKey, run.runId, 'stopped')
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_stage_agent_refused',
        launch.reason
      )
    }
    return this.recordStarted(
      projectKey,
      input.operationId,
      this.deps.runs.getRun(projectKey, run.runId) ?? run
    )
  }

  private isStartUnsettled(projectKey: string, operationId: string): boolean {
    return this.deps.runs.readEffect(projectKey, operationId, START_INTENT)?.status === 'executing'
  }

  private acquire(projectKey: string, operationId: string, workspace: HeldWorkspace) {
    const { prompt: goal, ...held } = workspace
    return this.deps.scope.acquire(projectKey, {
      mode: 'restricted-one-off',
      operationId: `acq_oo_${sha256Hex(operationId).slice(0, 20)}`,
      ...held,
      goal,
      workerLimit: 1
    })
  }

  private async release(
    projectKey: string,
    operationId: string,
    lease: { leaseId: string; token: string; scopeId: string }
  ): Promise<boolean> {
    const released = await this.deps.scope.release(projectKey, {
      operationId: `rel_rollback_${sha256Hex(operationId).slice(0, 20)}`,
      leaseId: lease.leaseId,
      token: lease.token,
      scopeId: lease.scopeId,
      outcome: 'failed',
      prUrl: null
    })
    return released.status === 'released' || released.status === 'already_released'
  }

  /**
   * Gives back the workspace an interrupted start may hold, so it can be refused. Asking again
   * for the same acquire returns the lease it kept. Throws while the release is unconfirmed.
   */
  async abandonStart(
    projectKey: string,
    operationId: string,
    workspace: HeldWorkspace
  ): Promise<void> {
    if (!this.isStartUnsettled(projectKey, operationId)) {
      return
    }
    const acquired = await this.acquire(projectKey, operationId, workspace)
    if (
      acquired.status === 'acquired' &&
      !(await this.release(projectKey, operationId, acquired.lease))
    ) {
      throw new Error('one_off_release_unconfirmed')
    }
    this.settleIntent(projectKey, operationId, 'failed', { code: 'abandoned' })
  }

  /** `abandonStart` for a caller that holds only the start's input. */
  abandon(projectKey: string, input: OneOffStartInput): Promise<void> {
    return this.abandonStart(projectKey, input.operationId, heldWorkspace(input))
  }

  /** Refuses approved starts that never made a run and can no longer be sent. */
  async refuseExpiredStarts(projectKey: string, deadline: number): Promise<void> {
    for (const effect of this.deps.runs.listExecutingEffects(projectKey, START_INTENT)) {
      if (Date.now() >= deadline) {
        return
      }
      const saved = expiredStart.safeParse(effect.payload)
      const applied = `apply_${sha256Hex(effect.operationId).slice(0, 20)}`
      if (
        !saved.success ||
        saved.data.expiresAt > this.nowMs() ||
        isOneOffStartPending(projectKey, effect.operationId) ||
        this.deps.runs.getAppliedRun(projectKey, applied)
      ) {
        continue
      }
      try {
        await this.abandonStart(projectKey, effect.operationId, saved.data.request)
        this.recordRefusal(projectKey, effect.operationId, 'approval_expired', 'approval_expired')
      } catch (error) {
        console.error('Could not release an expired start', projectKey, effect.operationId, error)
      }
    }
  }

  private settleIntent(
    projectKey: string,
    operationId: string,
    status: 'succeeded' | 'failed',
    result: unknown
  ): void {
    this.deps.runs.settleEffect(projectKey, { operationId, kind: START_INTENT, status, result })
  }

  private recordStarted(
    projectKey: string,
    operationId: string,
    run: PipelineRunRecord
  ): { status: 'started'; run: PipelineRunRecord } {
    this.settleIntent(projectKey, operationId, 'succeeded', { runId: run.runId })
    this.deps.runs.saveReceipt(
      projectKey,
      operationId,
      'oneoff.start',
      'committed',
      { workspaceId: run.oneOff?.workspaceId, pipelineId: run.pipelineId },
      { status: 'started', runId: run.runId },
      this.nowMs()
    )
    return { status: 'started', run }
  }

  async stop(
    projectKey: string,
    runId: string,
    expectedRevision?: number
  ): Promise<PipelineRunRecord | null> {
    return this.deps.engine.stopRun(projectKey, runId, 'stopped', expectedRevision)
  }

  private recordRefusal(
    projectKey: string,
    operationId: string,
    code: string,
    reason: string
  ): { status: 'refused'; code: string; reason: string } {
    const result = { status: 'refused' as const, code, reason }
    this.settleIntent(projectKey, operationId, 'failed', { code, reason })
    this.deps.runs.saveReceipt(
      projectKey,
      operationId,
      'oneoff.start',
      'refused',
      { code },
      result,
      this.nowMs()
    )
    return result
  }
}
