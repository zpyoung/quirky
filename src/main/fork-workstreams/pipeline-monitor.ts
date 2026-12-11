import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  PeerMemberState,
  PipelineSignalKind,
  PipelineStage,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { ResolvedLocalWorkspace } from './pipeline-gate-runner'
import type { PendingOrchestratorQuestion } from './pipeline-orchestrator-question'
import {
  UNANSWERED_QUESTION_MS,
  createTrackedSession,
  evaluateTrackedSessionTick,
  markSessionActivity,
  markWorkerNeedsInput,
  markWorkerResolved,
  resetTrackedSessionTimers,
  type ObservedStageSession,
  type PendingPromptInfo,
  type TrackedSession
} from './pipeline-monitor-timers'
import {
  defaultReadTreeFingerprint,
  findStageAndState,
  isLocalHostId,
  LIAISON_PIPELINE_SIGNAL_KINDS
} from './pipeline-stage-helpers'
import type { WorkstreamPipelineDecisionParams } from './workstream-decisions'
import type { WorkstreamSignal } from './workstream-service-ports'

export const MONITOR_POLL_MS = 15_000
export const ORCHESTRATOR_REWAKE_MS = 10 * 60_000
export const ORCHESTRATOR_UNRESPONSIVE_MS = 10 * 60_000
export { UNANSWERED_QUESTION_MS }
export type { ObservedStageSession, PendingPromptInfo }

export type PipelineMonitorDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
    activeIds(): Promise<string[]>
  }
  decisions: {
    fileForPipeline(
      workstreamId: string,
      params: WorkstreamPipelineDecisionParams
    ): Promise<{ decision: Decision }>
  }
  signal(workstreamId: string, signal: WorkstreamSignal, target?: 'orchestrator' | 'liaison'): void
  observeSession: (
    binding: StageSessionBinding
  ) => Promise<ObservedStageSession> | ObservedStageSession
  readPendingPrompt?: (
    sessionId: string
  ) => Promise<PendingPromptInfo | null> | PendingPromptInfo | null
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readTreeFingerprint?: (directory: string) => Promise<string | null>
  readPeerMemberState?: (hostId: string, workspaceKey: string) => Promise<PeerMemberState | null>
  cancelTurn: (sessionId: string, turnId?: string) => Promise<unknown>
  stopTerminalTurn: (sessionId: string) => Promise<unknown>
  oldestUnreadSignalAt: (runId: string) => Promise<number | null> | number | null
  isOrchestratorWorking: (workstream: Workstream) => Promise<boolean> | boolean
  readOrchestratorQuestion?: (workstream: Workstream) => PendingOrchestratorQuestion | null
  fenceOrchestratorMailbox: (runId: string) => Promise<void> | void
  notifyOrchestratorUnresponsive?: (
    workstream: Workstream,
    stage: PipelineStage,
    question?: PendingOrchestratorQuestion
  ) => void
  dismissOrchestratorUnresponsiveNotice?: (workstreamId: string) => void
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => { cancel(): void }
}

export class PipelineMonitor {
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel(): void }
  private readonly readTreeFingerprint: (directory: string) => Promise<string | null>
  private readonly tracked = new Map<string, TrackedSession>()
  private readonly orchestratorQuestionNotices = new Map<string, string>()
  private readonly pendingNeedsInput = new Map<
    string,
    { at: number; prompt: PendingPromptInfo | null }
  >()
  private pollTimer: { cancel(): void } | null = null
  private running = false
  private ticking: Promise<void> | null = null

  constructor(private readonly deps: PipelineMonitorDeps) {
    this.now = deps.now ?? Date.now
    this.readTreeFingerprint = deps.readTreeFingerprint ?? defaultReadTreeFingerprint
    this.setTimer =
      deps.setTimer ??
      ((run, delayMs) => {
        const timer = setTimeout(run, delayMs)
        timer.unref?.()
        return { cancel: () => clearTimeout(timer) }
      })
  }

  start(): void {
    if (this.running) {
      return
    }
    this.running = true
    this.scheduleNextTick()
  }

  stop(): void {
    this.running = false
    this.pollTimer?.cancel()
    this.pollTimer = null
  }

  onWorkerNeedsInput(sessionId: string, prompt?: PendingPromptInfo): void {
    const nowMs = this.now()
    const entry = this.tracked.get(sessionId)
    if (entry) {
      markWorkerNeedsInput(entry, nowMs, prompt)
      return
    }
    if (!this.pendingNeedsInput.has(sessionId)) {
      this.pendingNeedsInput.set(sessionId, { at: nowMs, prompt: prompt ?? null })
    } else if (prompt) {
      const existing = this.pendingNeedsInput.get(sessionId)!
      existing.prompt = prompt
    }
  }

  onWorkerResolved(sessionId: string): void {
    this.pendingNeedsInput.delete(sessionId)
    const entry = this.tracked.get(sessionId)
    if (entry) {
      markWorkerResolved(entry, this.now())
    }
  }

  onTurnProgress(sessionId: string): void {
    this.onWorkerResolved(sessionId)
  }

  onSessionActivity(sessionId: string): void {
    const entry = this.tracked.get(sessionId)
    if (entry) {
      markSessionActivity(entry, this.now())
    }
  }

  resetSessionTimers(sessionId: string): void {
    const entry = this.tracked.get(sessionId)
    if (entry) {
      resetTrackedSessionTimers(entry, this.now())
    }
  }

  removeSession(sessionId: string): void {
    this.tracked.delete(sessionId)
    this.pendingNeedsInput.delete(sessionId)
  }

  async onSessionEnded(sessionId: string): Promise<void> {
    const trackedEntry = this.tracked.get(sessionId)
    this.tracked.delete(sessionId)
    this.pendingNeedsInput.delete(sessionId)

    const nowMs = this.now()
    const at = new Date(nowMs).toISOString()

    const candidateIds = trackedEntry
      ? [trackedEntry.workstreamId]
      : await this.deps.workstreams.activeIds()

    for (const workstreamId of candidateIds) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const run = workstream.pipelineRun
      if (!run || run.status !== 'running') {
        continue
      }
      let matchedStage: PipelineStage | null = null
      let matchedBinding: StageSessionBinding | null = null

      for (const stage of run.definition.stages) {
        const state = run.stages[stage.id]
        const binding = state?.sessions.find(
          (candidate) => candidate.sessionId === sessionId && candidate.endedAt === null
        )
        if (binding) {
          matchedStage = stage
          matchedBinding = binding
          break
        }
      }

      if (!matchedStage || !matchedBinding) {
        continue
      }

      const stageId = matchedStage.id
      const isCurrentStage = run.currentStageId === stageId
      const currentState = run.stages[stageId]
      const stageStillOpen =
        isCurrentStage && (currentState?.status === 'open' || currentState?.status === 'in-round')

      await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftRun = draft.pipelineRun
        const draftState = draftRun?.stages[stageId]
        const draftBinding = draftState?.sessions.find(
          (candidate) => candidate.sessionId === sessionId && candidate.endedAt === null
        )
        if (draftBinding) {
          draftBinding.endedAt = at
          if (draftRun) {
            draftRun.updatedAt = at
          }
        }
      })

      if (stageStillOpen) {
        this.emitSignal(
          workstreamId,
          'stage-session-ended-early',
          `${stageId}:${matchedBinding.round ?? 0}:${sessionId}`,
          `Stage ${matchedStage.name} ${matchedBinding.role} session ${sessionId} ended early`
        )
      }
      return
    }
  }

  async acknowledgeOrchestratorActivity(workstreamId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const run = workstream.pipelineRun
    if (!run || (run.rewakeSentAt === null && run.orchestratorUnresponsiveSince === null)) {
      return
    }
    const at = new Date(this.now()).toISOString()
    await this.deps.workstreams.mutate(workstreamId, (draft) => {
      if (!draft.pipelineRun) {
        return
      }
      draft.pipelineRun.rewakeSentAt = null
      draft.pipelineRun.orchestratorUnresponsiveSince = null
      draft.pipelineRun.updatedAt = at
    })
    this.deps.dismissOrchestratorUnresponsiveNotice?.(workstreamId)
  }

  async tick(): Promise<void> {
    if (this.ticking) {
      return this.ticking
    }
    const work = this.runTick()
    this.ticking = work
    try {
      await work
    } finally {
      this.ticking = null
    }
  }

  private scheduleNextTick(): void {
    if (!this.running || this.pollTimer) {
      return
    }
    this.pollTimer = this.setTimer(() => {
      this.pollTimer = null
      void this.tick()
        .catch((error: unknown) => {
          console.warn('[pipelines] monitor tick failed', error)
        })
        .finally(() => {
          if (this.running) {
            this.scheduleNextTick()
          }
        })
    }, MONITOR_POLL_MS)
  }

  private async runTick(): Promise<void> {
    const nowMs = this.now()
    const activeIds = await this.deps.workstreams.activeIds()
    const liveKeys = new Set<string>()

    for (const workstreamId of activeIds) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const run = workstream.pipelineRun
      if (!run || run.status !== 'running' || !run.currentStageId) {
        this.dismissOrchestratorQuestionNotice(workstreamId)
        continue
      }
      const found = findStageAndState(run, run.currentStageId)
      if (!found) {
        this.dismissOrchestratorQuestionNotice(workstreamId)
        continue
      }
      const { stage, state } = found

      for (const binding of state.sessions) {
        if (binding.endedAt !== null) {
          continue
        }
        liveKeys.add(binding.sessionId)
        await this.tickSession(workstream, stage, binding, nowMs)
      }

      await this.checkUnresponsiveOrchestrator(workstream, stage, nowMs)
    }
    for (const workstreamId of this.orchestratorQuestionNotices.keys()) {
      if (!activeIds.includes(workstreamId)) {
        this.dismissOrchestratorQuestionNotice(workstreamId)
      }
    }

    for (const sessionId of this.tracked.keys()) {
      if (!liveKeys.has(sessionId)) {
        this.tracked.delete(sessionId)
      }
    }
  }

  private async tickSession(
    workstream: Workstream,
    stage: PipelineStage,
    binding: StageSessionBinding,
    nowMs: number
  ): Promise<void> {
    const run = workstream.pipelineRun!
    let entry = this.tracked.get(binding.sessionId)
    if (!entry || entry.pipelineRunId !== run.id || entry.stageId !== stage.id) {
      const pending = this.pendingNeedsInput.get(binding.sessionId)
      this.pendingNeedsInput.delete(binding.sessionId)
      const initialFingerprint =
        binding.role !== 'check' ? await this.readBindingFingerprint(workstream, binding) : null
      entry = createTrackedSession({
        workstreamId: workstream.id,
        pipelineRunId: run.id,
        stageId: stage.id,
        binding,
        nowMs,
        initialFingerprint,
        pending
      })
      this.tracked.set(binding.sessionId, entry)
    } else {
      entry.binding = binding
    }

    await evaluateTrackedSessionTick({
      deps: {
        workstreams: this.deps.workstreams,
        decisions: this.deps.decisions,
        observeSession: this.deps.observeSession,
        readPendingPrompt: this.deps.readPendingPrompt,
        cancelTurn: this.deps.cancelTurn,
        stopTerminalTurn: this.deps.stopTerminalTurn,
        readBindingFingerprint: (ws, b) => this.readBindingFingerprint(ws, b),
        emitSignal: (wsId, kind, subject, summary) => this.emitSignal(wsId, kind, subject, summary),
        onSessionEnded: (sessionId) => this.onSessionEnded(sessionId),
        onWorkerNeedsInput: (sessionId, prompt) => this.onWorkerNeedsInput(sessionId, prompt),
        onWorkerResolved: (sessionId) => this.onWorkerResolved(sessionId)
      },
      entry,
      workstream,
      stage,
      binding,
      nowMs
    })
  }

  private async readBindingFingerprint(
    workstream: Workstream,
    binding: StageSessionBinding
  ): Promise<string | null> {
    if (!binding.memberKey) {
      return null
    }
    if (isLocalHostId(binding.hostId, workstream.ownerHostId)) {
      const resolved = await this.deps.resolveLocalWorkspace(binding.memberKey)
      if (!resolved || resolved.kind !== 'git') {
        return null
      }
      return this.readTreeFingerprint(resolved.path)
    }
    if (!this.deps.readPeerMemberState) {
      return null
    }
    const state = await this.deps
      .readPeerMemberState(binding.hostId, binding.memberKey)
      .catch(() => null)
    return state?.treeFingerprint ?? null
  }

  private async checkUnresponsiveOrchestrator(
    workstream: Workstream,
    stage: PipelineStage,
    nowMs: number
  ): Promise<void> {
    const oldestUnreadAt = await this.deps.oldestUnreadSignalAt(workstream.runId)
    const current = this.deps.workstreams.get(workstream.id).workstream
    const run = current.pipelineRun
    if (
      current.archivedAt !== null ||
      run?.id !== workstream.pipelineRun?.id ||
      run?.status !== 'running' ||
      run.currentStageId !== stage.id
    ) {
      this.dismissOrchestratorQuestionNotice(workstream.id)
      return
    }
    if (oldestUnreadAt === null) {
      this.dismissOrchestratorQuestionNotice(workstream.id)
      if (run.rewakeSentAt !== null || run.orchestratorUnresponsiveSince !== null) {
        await this.acknowledgeOrchestratorActivity(workstream.id)
      }
      return
    }

    const question = this.deps.readOrchestratorQuestion?.(current)
    const noticeKey =
      question && JSON.stringify([run.id, stage.id, question.sessionId, question.promptId])
    const priorKey = this.orchestratorQuestionNotices.get(workstream.id)
    if (priorKey !== noticeKey) {
      this.dismissOrchestratorQuestionNotice(workstream.id)
    }
    if (question && noticeKey) {
      if (priorKey !== noticeKey && nowMs - oldestUnreadAt >= ORCHESTRATOR_REWAKE_MS) {
        this.orchestratorQuestionNotices.set(workstream.id, noticeKey)
        this.deps.notifyOrchestratorUnresponsive?.(current, stage, question)
      }
      return
    }

    if (await this.deps.isOrchestratorWorking(current)) {
      return
    }

    const at = new Date(nowMs).toISOString()

    if (run.rewakeSentAt === null) {
      if (nowMs - oldestUnreadAt >= ORCHESTRATOR_REWAKE_MS) {
        await this.deps.fenceOrchestratorMailbox(workstream.runId)
        await this.deps.workstreams.mutate(workstream.id, (draft) => {
          if (draft.pipelineRun && draft.pipelineRun.id === run.id) {
            draft.pipelineRun.rewakeSentAt = at
            draft.pipelineRun.updatedAt = at
          }
        })
        this.emitSignal(
          workstream.id,
          'stage-rewake',
          `${run.id}:rewake`,
          `Re-waking orchestrator for ${stage.name} (unread signals waiting since ${new Date(oldestUnreadAt).toISOString()})`
        )
      }
      return
    }

    if (run.orchestratorUnresponsiveSince === null) {
      const rewakeMs = Date.parse(run.rewakeSentAt)
      if (Number.isFinite(rewakeMs) && nowMs - rewakeMs >= ORCHESTRATOR_UNRESPONSIVE_MS) {
        const updated = await this.deps.workstreams.mutate(workstream.id, (draft) => {
          if (draft.pipelineRun && draft.pipelineRun.id === run.id) {
            draft.pipelineRun.orchestratorUnresponsiveSince = at
            draft.pipelineRun.updatedAt = at
          }
        })
        this.deps.notifyOrchestratorUnresponsive?.(updated, stage)
        this.emitSignal(
          workstream.id,
          'stage-orchestrator-unresponsive',
          `${stage.id}:${run.stages[stage.id]?.round ?? 0}`,
          `Orchestrator is unresponsive on ${stage.name} after re-wake`
        )
      }
    }
  }

  private dismissOrchestratorQuestionNotice(workstreamId: string): void {
    if (this.orchestratorQuestionNotices.delete(workstreamId)) {
      this.deps.dismissOrchestratorUnresponsiveNotice?.(workstreamId)
    }
  }

  private emitSignal(
    workstreamId: string,
    kind: PipelineSignalKind,
    subject: string,
    summary: string
  ): void {
    const signal: WorkstreamSignal = { kind, subject, summary }
    this.deps.signal(workstreamId, signal, 'orchestrator')
    if (Object.hasOwn(LIAISON_PIPELINE_SIGNAL_KINDS, kind)) {
      this.deps.signal(workstreamId, signal, 'liaison')
    }
  }
}
