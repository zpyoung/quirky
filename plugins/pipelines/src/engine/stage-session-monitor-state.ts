import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import type {
  PipelineRunRecord,
  StageDecisionKind,
  StageRunState,
  StageSessionBinding,
  StageSessionMonitorState
} from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import type { WorkerObservationPort } from './worker-observation-port'

/** How long a worker question may wait before Pipelines escalates it to the owner. */
export const UNANSWERED_QUESTION_MS = 5 * 60_000

export type MonitorPrompt = {
  question: string
  options: { id: string; label: string }[]
}

export type StageSessionMonitorDeps = {
  runs: PipelineRunStore
  scope: WorkstreamsScopePort
  gates: GateExecutionPorts
  /**
   * Null, or a provider that answers unavailable, means an older Workstreams: every tick
   * is skipped and no timer moves, exactly as if monitors did not exist.
   */
  workerObservation: WorkerObservationPort | null
  /**
   * Applies settled monitor decisions (continue reset, relaunch stop+launch, answer
   * forwarding). Absent on older wiring: timers still reset, side effects are skipped.
   */
  reconcileSettlements?: (ctx: StageSessionSettlementContext) => Promise<void>
  nowMs?: () => number
}

export type StageSessionSettlementContext = {
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  binding: StageSessionBinding
  projectKey: string
  nowMs: number
}

export type MonitorDecisionAction = {
  kind: StageDecisionKind
  body: string
  sessionId: string
}

export function createStageSessionMonitorState(args: {
  sessionId: string
  nowMs: number
  initialFingerprint: string | null
  pending?: { at: number; prompt: MonitorPrompt | null }
}): StageSessionMonitorState {
  return {
    sessionId: args.sessionId,
    activeWorkingMs: 0,
    lastTickAt: args.nowMs,
    lastActivityAt: args.nowMs,
    lastFileChangeAt: args.nowMs,
    lastTreeFingerprint: args.initialFingerprint,
    observedState: null,
    seenWorking: false,
    waitingOnUser: args.pending !== undefined,
    waitingObservedAttention: false,
    waitingStartedAt: args.pending?.at ?? null,
    pendingQuestion: args.pending?.prompt?.question ?? null,
    pendingOptions: args.pending?.prompt?.options ?? [],
    unansweredQuestionFiled: false,
    unansweredDecisionId: null,
    softLimitNotified: false,
    hardLimitInterruptSucceeded: false,
    hardLimitDecisionFiled: false,
    hardLimitDecisionId: null,
    hardLimitEpoch: 0,
    idleNotified: false,
    turnEndedIdleNotified: false,
    noProgressNotified: false,
    lastTurnId: null,
    consecutiveFails: null,
    seenToolCallIds: [],
    continueResetFor: null,
    relaunchResetFor: null,
    hardInterruptEffect: null,
    relaunchActedFor: null,
    answerForwardedFor: null
  }
}

export function markStageSessionMonitorNeedsInput(
  entry: StageSessionMonitorState,
  nowMs: number,
  prompt?: MonitorPrompt | null
): void {
  if (!entry.waitingOnUser) {
    entry.waitingOnUser = true
    entry.waitingObservedAttention = false
    entry.waitingStartedAt = nowMs
    entry.unansweredQuestionFiled = false
    entry.unansweredDecisionId = null
  }
  if (prompt) {
    entry.pendingQuestion = prompt.question
    entry.pendingOptions = prompt.options
  }
}

export function markStageSessionMonitorResolved(
  entry: StageSessionMonitorState,
  nowMs: number
): void {
  entry.waitingOnUser = false
  entry.waitingObservedAttention = false
  entry.waitingStartedAt = null
  entry.pendingQuestion = null
  entry.pendingOptions = []
  entry.unansweredQuestionFiled = false
  entry.unansweredDecisionId = null
  entry.lastActivityAt = nowMs
  entry.idleNotified = false
  entry.turnEndedIdleNotified = false
}

export function markStageSessionMonitorActivity(
  entry: StageSessionMonitorState,
  nowMs: number
): void {
  entry.lastActivityAt = nowMs
  entry.idleNotified = false
  entry.turnEndedIdleNotified = false
}

/** Native timer reset after an owner lets a session continue past its hard limit. */
export function resetStageSessionMonitorTimers(
  entry: StageSessionMonitorState,
  nowMs: number
): void {
  entry.activeWorkingMs = 0
  entry.lastTickAt = nowMs
  entry.lastActivityAt = nowMs
  entry.lastFileChangeAt = nowMs
  entry.softLimitNotified = false
  entry.hardLimitInterruptSucceeded = false
  entry.hardLimitDecisionFiled = false
  entry.hardLimitDecisionId = null
  entry.hardInterruptEffect = null
  entry.hardLimitEpoch += 1
  entry.idleNotified = false
  entry.turnEndedIdleNotified = false
  entry.noProgressNotified = false
  entry.consecutiveFails = null
  entry.seenToolCallIds = []
}

/**
 * Records a `scope.worker.waiting` event before the next poll, so the five-minute
 * unanswered-question clock starts when the worker asked, not when a tick noticed.
 * Returns false when the run moved meanwhile; polling still catches the wait.
 */
export async function primeStageSessionWaiting(
  runs: PipelineRunStore,
  projectKey: string,
  event: {
    scopeId: string
    sessionId: string
    question: string
    options: readonly { id: string; label: string }[]
  },
  nowMs: number = Date.now()
): Promise<boolean> {
  const run = runs.getActiveRunByScope(projectKey, event.scopeId)
  if (!run) {
    return false
  }
  for (const state of Object.values(run.stages)) {
    const binding = state.sessions.find(
      (s) => s.sessionId === event.sessionId && s.endedAt === null
    )
    if (!binding) {
      continue
    }
    const prompt: MonitorPrompt = {
      question: event.question,
      options: event.options.map((o) => ({ id: o.id, label: o.label }))
    }
    state.monitor ??= {}
    const entry =
      state.monitor[event.sessionId] ??
      createStageSessionMonitorState({
        sessionId: event.sessionId,
        nowMs,
        initialFingerprint: null,
        pending: { at: nowMs, prompt }
      })
    state.monitor[event.sessionId] = entry
    markStageSessionMonitorNeedsInput(entry, nowMs, prompt)
    const expected = run.revision
    run.revision += 1
    run.updatedAt = new Date(nowMs).toISOString()
    try {
      runs.commitRun(run, expected)
    } catch {
      return false
    }
    return true
  }
  return false
}

/**
 * A filed flag whose decision never landed (the worker stopped between saving the flag
 * and filing the card) would pause a session for ever, so it is cleared and retried.
 */
export function reconcileLostFilings(state: StageRunState, entry: StageSessionMonitorState): void {
  const lost = (kind: StageDecisionKind, decisionId: string | null, filed: boolean): boolean => {
    if (!filed) {
      return false
    }
    if (state.filing?.decision.kind === kind) {
      return false
    }
    if (decisionId) {
      return !state.decisions.some((d) => d.decisionId === decisionId)
    }
    return !state.decisions.some((d) => d.kind === kind && d.state === 'pending')
  }
  if (lost('unanswered-question', entry.unansweredDecisionId, entry.unansweredQuestionFiled)) {
    entry.unansweredQuestionFiled = false
    entry.unansweredDecisionId = null
  }
  if (lost('stuck-hard-limit', entry.hardLimitDecisionId, entry.hardLimitDecisionFiled)) {
    entry.hardLimitDecisionFiled = false
    entry.hardLimitDecisionId = null
  }
}

/** An owner's "continue" (or "relaunch") answer resets this session's timers, once. */
export function applySettledTimerResets(
  state: StageRunState,
  entry: StageSessionMonitorState,
  nowMs: number
): void {
  for (const decision of state.decisions) {
    if (
      decision.kind !== 'stuck-hard-limit' ||
      decision.state !== 'settled' ||
      !decision.optionId
    ) {
      continue
    }
    const linked =
      entry.hardLimitDecisionId === decision.decisionId ||
      (entry.hardLimitDecisionId === null && entry.hardLimitDecisionFiled)
    if (!linked) {
      continue
    }
    if (decision.optionId === 'continue' && entry.continueResetFor !== decision.decisionId) {
      resetStageSessionMonitorTimers(entry, nowMs)
      entry.continueResetFor = decision.decisionId
    } else if (decision.optionId === 'relaunch' && entry.relaunchResetFor !== decision.decisionId) {
      resetStageSessionMonitorTimers(entry, nowMs)
      entry.relaunchResetFor = decision.decisionId
    }
  }
}

export function hasOpenSessionDecision(
  state: StageRunState,
  entry: StageSessionMonitorState
): boolean {
  return state.decisions.some(
    (d) =>
      d.state === 'pending' &&
      ((d.kind === 'unanswered-question' && entry.unansweredQuestionFiled) ||
        (d.kind === 'stuck-hard-limit' && entry.hardLimitDecisionFiled))
  )
}
