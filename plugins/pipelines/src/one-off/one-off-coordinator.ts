import { pipelineNeedsGit } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import type { DefinitionLibrary } from '../library/definition-library'
import type { RunLaunchContext } from '../replay/run-evidence'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineEngine } from '../engine/pipeline-engine'
import type { PipelineRunRecord } from '../engine/run-state'
import { pipelineRunId, type PipelineRunStore } from '../engine/run-store'
import type { WorkstreamsScopePort } from '../engine/scope-port'
import type { SkipFacts } from '../engine/skip-evaluator'
import { launchOneOffStageAgent } from './one-off-stage-launch'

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
   */
  async start(
    projectKey: string,
    input: {
      operationId: string
      workspaceId: string
      hostId?: string
      workspaceLabel: string
      pipelineId: string
      goal: string
      startedBy: 'user' | 'agent' | 'plugin'
      trackerRef?: Record<string, unknown> | null
      launchContext?: RunLaunchContext
      skipFacts?: SkipFacts
    }
  ): Promise<
    | { status: 'started'; run: PipelineRunRecord }
    | { status: 'refused'; code: string; reason: string }
  > {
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
    if (appliedRun) {
      return this.recordStarted(projectKey, input.operationId, appliedRun)
    }

    if (!input.goal.trim() && !input.trackerRef) {
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_goal_required',
        'A goal or tracker reference is required.'
      )
    }
    const existingActive = this.deps.runs.getActiveOneOffByWorkspace(projectKey, input.workspaceId)
    if (existingActive) {
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_run_active',
        'Workspace already has an active one-off run.'
      )
    }
    const def = this.deps.library.get(projectKey, input.pipelineId)
    if (!def || !def.valid || !def.definition || def.archivedAt !== null) {
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_pipeline_unavailable',
        'Pipeline definition is invalid or unavailable.'
      )
    }
    if (input.workspaceId.startsWith('folder:') && pipelineNeedsGit(def.definition)) {
      return this.recordRefusal(
        projectKey,
        input.operationId,
        'one_off_pipeline_unavailable',
        'Selected pipeline requires a Git workspace.'
      )
    }

    const hostId = input.hostId ?? 'local'
    const acquired = await this.deps.scope.acquire(projectKey, {
      mode: 'restricted-one-off',
      operationId: `acq_oo_${sha256Hex(input.operationId).slice(0, 20)}`,
      workspaceId: input.workspaceId,
      hostId,
      workspaceLabel: input.workspaceLabel,
      goal: input.goal || String(input.trackerRef?.id ?? 'tracker'),
      workerLimit: 1
    })
    if (acquired.status !== 'acquired') {
      return this.recordRefusal(projectKey, input.operationId, acquired.code, acquired.reason)
    }

    let run: PipelineRunRecord
    try {
      run = await this.deps.engine.apply(projectKey, {
        scopeId: acquired.snapshot.scopeId,
        pipelineId: input.pipelineId,
        operationId: applyOperationId,
        skipFacts: input.skipFacts,
        launchContext: input.launchContext,
        oneOff: {
          workspaceId: input.workspaceId,
          hostId,
          workspaceLabel: input.workspaceLabel,
          goal: input.goal,
          startedBy: input.startedBy,
          outcome: null,
          prUrl: null,
          trackerRef: input.trackerRef ?? null
        },
        preAcquired: { snapshot: acquired.snapshot, lease: acquired.lease }
      })
    } catch (error) {
      const saved = this.deps.runs.getRun(
        projectKey,
        pipelineRunId(projectKey, acquired.snapshot.scopeId, applyOperationId)
      )
      if (!saved) {
        const released = await this.deps.scope.release(projectKey, {
          operationId: `rel_rollback_${sha256Hex(input.operationId).slice(0, 20)}`,
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: acquired.snapshot.scopeId,
          outcome: 'failed',
          prUrl: null
        })
        if (released.status !== 'released' && released.status !== 'already_released') {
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

  private recordStarted(
    projectKey: string,
    operationId: string,
    run: PipelineRunRecord
  ): { status: 'started'; run: PipelineRunRecord } {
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

  async stop(projectKey: string, runId: string): Promise<PipelineRunRecord | null> {
    return this.deps.engine.stopRun(projectKey, runId, 'stopped')
  }

  private recordRefusal(
    projectKey: string,
    operationId: string,
    code: string,
    reason: string
  ): { status: 'refused'; code: string; reason: string } {
    const result = { status: 'refused' as const, code, reason }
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
