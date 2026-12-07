import type { AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import type { Decision, DecisionOption } from '../../shared/fork-workstreams/workstream-decision-types'
import type {
  PeerMemberState,
  PipelineSignalKind,
  PipelineStage,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  deriveTestResult,
  shellCommandOf,
  tailOf
} from '../native-chat/agent-session-timeline/test-result-derivation'
import type { ResolvedLocalWorkspace } from './pipeline-gate-runner'
import {
  buildStageDecisionQuestion,
  defaultReadTreeFingerprint,
  findStageAndState,
  isLocalHostId,
  LIAISON_PIPELINE_SIGNAL_KINDS
} from './pipeline-stage-helpers'
import type { WorkstreamPipelineDecisionParams } from './workstream-decisions'
import type { WorkstreamSignal } from './workstream-service-ports'

export const MONITOR_POLL_MS = 15_000
export const UNANSWERED_QUESTION_MS = 5 * 60_000
export const ORCHESTRATOR_REWAKE_MS = 10 * 60_000
export const ORCHESTRATOR_UNRESPONSIVE_MS = 10 * 60_000
const CONSECUTIVE_FAIL_THRESHOLD = 3

export type ObservedStageSession = {
  alive: boolean
  status: 'working' | 'attention' | 'idle'
  lastActivityAt?: number | null
  turnId?: string | null
  hasCompletedTurn?: boolean
  toolCalls?: readonly AgentJournalToolCallItem[]
}

export type PendingPromptInfo = {
  question: string
  options?: DecisionOption[]
}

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
  signal(
    workstreamId: string,
    signal: WorkstreamSignal,
    target?: 'orchestrator' | 'liaison'
  ): void
  observeSession: (binding: StageSessionBinding) => Promise<ObservedStageSession> | ObservedStageSession
  readPendingPrompt?: (
    sessionId: string
  ) => Promise<PendingPromptInfo | null> | PendingPromptInfo | null
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readTreeFingerprint?: (directory: string) => Promise<string | null>
  readPeerMemberState?: (
    hostId: string,
    workspaceKey: string
  ) => Promise<PeerMemberState | null>
  cancelTurn: (sessionId: string, turnId?: string) => Promise<unknown>
  stopTerminalTurn: (sessionId: string) => Promise<unknown>
  oldestUnreadSignalAt: (runId: string) => Promise<number | null> | number | null
  isOrchestratorWorking: (workstream: Workstream) => Promise<boolean> | boolean
  fenceOrchestratorMailbox: (runId: string) => Promise<void> | void
  notifyOrchestratorUnresponsive?: (workstream: Workstream, stage: PipelineStage) => void
  dismissOrchestratorUnresponsiveNotice?: (workstreamId: string) => void
  now?: () => number
  setTimer?: (run: () => void, delayMs: number) => { cancel(): void }
}

type TrackedSession = {
  workstreamId: string
  pipelineRunId: string
  stageId: string
  binding: StageSessionBinding
  activeWorkingMs: number
  lastTickAt: number
  lastActivityAt: number
  lastFileChangeAt: number
  lastTreeFingerprint: string | null
  waitingOnUser: boolean
  waitingObservedAttention: boolean
  waitingStartedAt: number | null
  pendingPrompt: PendingPromptInfo | null
  unansweredQuestionFiled: boolean
  softLimitNotified: boolean
  hardLimitInterruptSucceeded: boolean
  hardLimitDecisionFiled: boolean
  idleNotified: boolean
  turnEndedIdleNotified: boolean
  noProgressNotified: boolean
  lastTurnId: string | null
  consecutiveFails: { signature: string; count: number } | null
  seenToolCallIds: Set<string>
}

export class PipelineMonitor {
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel(): void }
  private readonly readTreeFingerprint: (directory: string) => Promise<string | null>
  private readonly tracked = new Map<string, TrackedSession>()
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
      if (!entry.waitingOnUser) {
        entry.waitingOnUser = true
        entry.waitingObservedAttention = false
        entry.waitingStartedAt = nowMs
        entry.unansweredQuestionFiled = false
      }
      if (prompt) {
        entry.pendingPrompt = prompt
      }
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
      entry.waitingOnUser = false
      entry.waitingObservedAttention = false
      entry.waitingStartedAt = null
      entry.pendingPrompt = null
      entry.unansweredQuestionFiled = false
      entry.lastActivityAt = this.now()
      entry.idleNotified = false
      entry.turnEndedIdleNotified = false
    }
  }

  onTurnProgress(sessionId: string): void {
    this.onWorkerResolved(sessionId)
  }

  onSessionActivity(sessionId: string): void {
    const nowMs = this.now()
    const entry = this.tracked.get(sessionId)
    if (entry) {
      entry.lastActivityAt = nowMs
      entry.idleNotified = false
      entry.turnEndedIdleNotified = false
    }
  }

  resetSessionTimers(sessionId: string): void {
    const nowMs = this.now()
    const entry = this.tracked.get(sessionId)
    if (entry) {
      entry.activeWorkingMs = 0
      entry.lastTickAt = nowMs
      entry.lastActivityAt = nowMs
      entry.lastFileChangeAt = nowMs
      entry.softLimitNotified = false
      entry.hardLimitInterruptSucceeded = false
      entry.hardLimitDecisionFiled = false
      entry.idleNotified = false
      entry.turnEndedIdleNotified = false
      entry.noProgressNotified = false
      entry.consecutiveFails = null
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
        isCurrentStage &&
        (currentState?.status === 'open' || currentState?.status === 'in-round')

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
        continue
      }
      const found = findStageAndState(run, run.currentStageId)
      if (!found) {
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
      entry = {
        workstreamId: workstream.id,
        pipelineRunId: run.id,
        stageId: stage.id,
        binding,
        activeWorkingMs: 0,
        lastTickAt: nowMs,
        lastActivityAt: nowMs,
        lastFileChangeAt: nowMs,
        lastTreeFingerprint: initialFingerprint,
        waitingOnUser: pending !== undefined,
        waitingObservedAttention: false,
        waitingStartedAt: pending?.at ?? null,
        pendingPrompt: pending?.prompt ?? null,
        unansweredQuestionFiled: false,
        softLimitNotified: false,
        hardLimitInterruptSucceeded: false,
        hardLimitDecisionFiled: false,
        idleNotified: false,
        turnEndedIdleNotified: false,
        noProgressNotified: false,
        lastTurnId: null,
        consecutiveFails: null,
        seenToolCallIds: new Set()
      }
      this.tracked.set(binding.sessionId, entry)
    } else {
      entry.binding = binding
    }

    const dt = Math.max(0, nowMs - entry.lastTickAt)
    entry.lastTickAt = nowMs

    const obs = await this.deps.observeSession(binding)
    if (!obs.alive) {
      await this.onSessionEnded(binding.sessionId)
      return
    }

    if (obs.lastActivityAt && obs.lastActivityAt > entry.lastActivityAt) {
      entry.lastActivityAt = obs.lastActivityAt
      entry.idleNotified = false
    }

    if (obs.status === 'attention') {
      if (!entry.waitingOnUser) {
        this.onWorkerNeedsInput(binding.sessionId)
      }
      entry.waitingObservedAttention = true
    } else if (obs.status === 'working' && entry.waitingOnUser && entry.waitingObservedAttention) {
      this.onWorkerResolved(binding.sessionId)
    }

    // 1. Unanswered prompt escalation (5m) runs while waitingOnUser
    if (
      entry.waitingOnUser &&
      entry.waitingStartedAt !== null &&
      !entry.unansweredQuestionFiled &&
      nowMs - entry.waitingStartedAt >= UNANSWERED_QUESTION_MS
    ) {
      entry.unansweredQuestionFiled = true
      const prompt =
        entry.pendingPrompt ??
        (await this.deps.readPendingPrompt?.(binding.sessionId)) ?? {
          question: 'Waiting for an answer',
          options: []
        }
      const subject = `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`
      this.emitSignal(
        workstream.id,
        'stage-question-unanswered',
        subject,
        `${binding.sessionId} in ${stage.name} has an unanswered question (${prompt.question})`
      )
      await this.deps.decisions.fileForPipeline(workstream.id, {
        question: buildStageDecisionQuestion({
          kind: 'unanswered-question',
          stage,
          state: run.stages[stage.id]!,
          sessionId: binding.sessionId,
          question: prompt.question
        }),
        options: optionsForStageDecision('unanswered-question', {
          flatOptions: prompt.options
        }),
        refs: { workerSessionIds: [binding.sessionId] },
        workerSessionId: binding.sessionId,
        skipBatchWindow: true,
        stage: {
          kind: 'unanswered-question',
          pipelineRunId: run.id,
          stageId: stage.id,
          round: binding.round,
          sessionId: binding.sessionId,
          skill: null,
          degradedFrom: [],
          memberKeys: binding.memberKey ? [binding.memberKey] : []
        }
      })
    }

    // 2. Per-session pause: interactive stage or open escalation/unanswered-question decision pauses ONLY this session
    const hasOpenSessionDecision = (workstream.decisions ?? []).some(
      (decision) =>
        decision.state !== 'settled' &&
        (decision.source.workerSessionId === binding.sessionId ||
          (decision.stage?.pipelineRunId === run.id &&
            decision.stage.stageId === stage.id &&
            decision.stage.sessionId === binding.sessionId &&
            decision.stage.kind === 'unanswered-question'))
    )
    if (stage.interactive || entry.waitingOnUser || hasOpenSessionDecision) {
      return
    }

    // 3. Working vs idle
    if (obs.status === 'working') {
      entry.activeWorkingMs += dt
      entry.turnEndedIdleNotified = false

      if (
        !entry.idleNotified &&
        nowMs - entry.lastActivityAt >= stage.limits.idleMinutes * 60_000
      ) {
        entry.idleNotified = true
        this.emitSignal(
          workstream.id,
          'stage-session-idle',
          `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
          `${binding.sessionId} in ${stage.name} has been idle for ${stage.limits.idleMinutes}m`
        )
      }

      this.inspectRepeatedFailingCommands(workstream.id, stage, binding, entry, obs)
    } else if (obs.status === 'idle' && obs.hasCompletedTurn && !entry.turnEndedIdleNotified) {
      entry.turnEndedIdleNotified = true
      entry.idleNotified = true
      this.emitSignal(
        workstream.id,
        'stage-session-idle',
        `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
        `${binding.sessionId} turn ended while ${stage.name} stays open`
      )
    }

    // 4. File-change no-progress (work and fix ONLY, never check)
    if (binding.role !== 'check') {
      const fp = await this.readBindingFingerprint(workstream, binding)
      if (fp !== null) {
        if (entry.lastTreeFingerprint !== null && fp !== entry.lastTreeFingerprint) {
          entry.lastTreeFingerprint = fp
          entry.lastFileChangeAt = nowMs
          entry.noProgressNotified = false
        } else {
          if (entry.lastTreeFingerprint === null) {
            entry.lastTreeFingerprint = fp
          }
          if (
            !entry.noProgressNotified &&
            nowMs - entry.lastFileChangeAt >= stage.limits.noProgressMinutes * 60_000
          ) {
            entry.noProgressNotified = true
            this.emitSignal(
              workstream.id,
              'stage-session-no-progress',
              `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
              `${binding.sessionId} in ${stage.name} made no file changes for ${stage.limits.noProgressMinutes}m`
            )
          }
        }
      }
    }

    // 5. Soft & Hard limits
    if (
      !entry.softLimitNotified &&
      entry.activeWorkingMs >= stage.limits.softMinutes * 60_000
    ) {
      entry.softLimitNotified = true
      this.emitSignal(
        workstream.id,
        'stage-session-over-budget',
        `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
        `${binding.sessionId} in ${stage.name} exceeded soft limit (${stage.limits.softMinutes}m)`
      )
    }

    if (
      (!entry.hardLimitInterruptSucceeded || !entry.hardLimitDecisionFiled) &&
      entry.activeWorkingMs >= stage.limits.hardMinutes * 60_000
    ) {
      let interruptError: unknown = null
      if (!entry.hardLimitInterruptSucceeded) {
        try {
          await (binding.surface === 'chat'
            ? this.deps.cancelTurn(binding.sessionId, obs.turnId ?? undefined)
            : this.deps.stopTerminalTurn(binding.sessionId))
          entry.hardLimitInterruptSucceeded = true
        } catch (error) {
          interruptError = error
          console.warn(`[pipelines] hard-limit interrupt failed for ${binding.sessionId}`, error)
        }
      }

      if (!entry.hardLimitDecisionFiled) {
        const at = new Date(nowMs).toISOString()
        const interruptNote =
          interruptError === null
            ? ''
            : ` (interrupt failed: ${interruptError instanceof Error ? interruptError.message : String(interruptError)})`
        try {
          await this.deps.decisions.fileForPipeline(workstream.id, {
            question: buildStageDecisionQuestion({
              kind: 'stuck-hard-limit',
              stage,
              state: run.stages[stage.id]!,
              sessionId: binding.sessionId
            }),
            options: optionsForStageDecision('stuck-hard-limit'),
            stage: {
              kind: 'stuck-hard-limit',
              pipelineRunId: run.id,
              stageId: stage.id,
              round: binding.round,
              sessionId: binding.sessionId,
              skill: null,
              degradedFrom: [],
              memberKeys: binding.memberKey ? [binding.memberKey] : []
            }
          })
          entry.hardLimitDecisionFiled = true
          await this.deps.workstreams
            .mutate(workstream.id, (draft) => {
              draft.activity.push({
                at,
                kind: 'stage-stuck',
                summary: `${binding.sessionId} in ${stage.name} reached hard limit (${stage.limits.hardMinutes}m)${interruptNote}`,
                subject: stage.id
              })
            })
            .catch((error: unknown) => {
              console.warn(
                `[pipelines] failed to record stage-stuck activity for ${binding.sessionId}`,
                error
              )
            })
        } catch (error) {
          console.warn(
            `[pipelines] failed to file stuck-hard-limit decision for ${binding.sessionId}`,
            error
          )
        }
      }
    }
  }

  private inspectRepeatedFailingCommands(
    workstreamId: string,
    stage: PipelineStage,
    binding: StageSessionBinding,
    entry: TrackedSession,
    obs: ObservedStageSession
  ): void {
    const turnId = obs.turnId ?? null
    if (turnId !== entry.lastTurnId) {
      entry.lastTurnId = turnId
      entry.consecutiveFails = null
      entry.seenToolCallIds.clear()
    }

    const calls = obs.toolCalls ?? []
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index]!
      const callKey = call.callId ?? `idx:${index}`
      if (call.state === 'running' || entry.seenToolCallIds.has(callKey)) {
        continue
      }
      entry.seenToolCallIds.add(callKey)
      const cmd = shellCommandOf(call)
      if (!cmd) {
        continue
      }
      const testResult = deriveTestResult(call, callKey)
      const failed =
        testResult?.state === 'failed' ||
        call.state === 'failed' ||
        (call.exitCode !== undefined && call.exitCode !== 0)
      if (!failed) {
        entry.consecutiveFails = null
        continue
      }
      const normalizedCmd = cmd.replace(/\s+/g, ' ').trim()
      const exitCode = call.exitCode ?? (call.state === 'failed' ? 1 : 0)
      const stderrTail = tailOf(call.output?.head ?? '') ?? ''
      const signature = `${normalizedCmd}\0${exitCode}\0${stderrTail}`
      if (entry.consecutiveFails?.signature === signature) {
        entry.consecutiveFails.count += 1
      } else {
        entry.consecutiveFails = { signature, count: 1 }
      }
      if (entry.consecutiveFails.count >= CONSECUTIVE_FAIL_THRESHOLD && !entry.noProgressNotified) {
        entry.noProgressNotified = true
        this.emitSignal(
          workstreamId,
          'stage-session-no-progress',
          `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
          `${binding.sessionId} in ${stage.name} repeated failing command "${normalizedCmd}" ${CONSECUTIVE_FAIL_THRESHOLD} times`
        )
      }
    }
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
    const run = workstream.pipelineRun!
    const oldestUnreadAt = await this.deps.oldestUnreadSignalAt(workstream.runId)
    if (oldestUnreadAt === null) {
      if (run.rewakeSentAt !== null || run.orchestratorUnresponsiveSince !== null) {
        await this.acknowledgeOrchestratorActivity(workstream.id)
      }
      return
    }

    if (await this.deps.isOrchestratorWorking(workstream)) {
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
