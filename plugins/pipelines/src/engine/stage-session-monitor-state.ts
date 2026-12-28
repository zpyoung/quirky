import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import type {
  PipelineRunRecord,
  StageDecisionKind,
  StageDecisionRecord,
  StageRunState,
  StageSessionBinding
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

/**
 * One stage session's passive monitor timers. Worker-local only: never saved on the run,
 * so observing a session can never bump the run revision, touch its timestamps, or
 * invalidate a check, gate or recovery read that shares the record. A worker restart
 * resets the clocks, exactly as the native monitor's in-memory tracking did.
 */
export type StageSessionMonitorState = {
  sessionId: string
  activeWorkingMs: number
  lastTickAt: number
  lastActivityAt: number
  lastFileChangeAt: number
  lastTreeFingerprint: string | null
  observedState: 'working' | 'attention' | 'idle' | 'ended' | null
  seenWorking: boolean
  waitingOnUser: boolean
  waitingObservedAttention: boolean
  waitingStartedAt: number | null
  pendingQuestion: string | null
  pendingOptions: { id: string; label: string }[]
  unansweredQuestionFiled: boolean
  unansweredDecisionId: string | null
  softLimitNotified: boolean
  hardLimitInterruptSucceeded: boolean
  hardLimitDecisionFiled: boolean
  hardLimitDecisionId: string | null
  hardLimitEpoch: number
  idleNotified: boolean
  turnEndedIdleNotified: boolean
  noProgressNotified: boolean
  lastTurnId: string | null
  consecutiveFails: { signature: string; count: number } | null
  seenToolCallIds: string[]
  continueResetFor: string | null
  relaunchResetFor: string | null
  hardInterruptEffect: 'turn-cancelled' | 'session-stopped' | null
  relaunchActedFor: string | null
  answerForwardedFor: string | null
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
  decisions: StageDecisionRecord[]
  entry: StageSessionMonitorState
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

const monitorEntries = new Map<string, StageSessionMonitorState>()

function monitorEntryKey(
  projectKey: string,
  runId: string,
  stageId: string,
  sessionId: string
): string {
  return [projectKey, runId, stageId, sessionId].join('\0')
}

/** The live entry for one session, when this worker has observed it. Tests read timers here. */
export function peekStageSessionMonitorEntry(
  projectKey: string,
  runId: string,
  stageId: string,
  sessionId: string
): StageSessionMonitorState | undefined {
  return monitorEntries.get(monitorEntryKey(projectKey, runId, stageId, sessionId))
}

export function storeStageSessionMonitorEntry(
  projectKey: string,
  runId: string,
  stageId: string,
  entry: StageSessionMonitorState
): void {
  monitorEntries.set(monitorEntryKey(projectKey, runId, stageId, entry.sessionId), entry)
}

/** The entry for one session, creating a fresh one when this worker has not observed it yet. */
export function ensureStageSessionMonitorEntry(args: {
  projectKey: string
  runId: string
  stageId: string
  sessionId: string
  nowMs: number
}): StageSessionMonitorState {
  const existing = peekStageSessionMonitorEntry(
    args.projectKey,
    args.runId,
    args.stageId,
    args.sessionId
  )
  if (existing) {
    return existing
  }
  const entry = createStageSessionMonitorState({
    sessionId: args.sessionId,
    nowMs: args.nowMs,
    initialFingerprint: null
  })
  storeStageSessionMonitorEntry(args.projectKey, args.runId, args.stageId, entry)
  return entry
}

/** Drops entries the keep predicate rejects; called each pass for ended sessions and runs. */
export function pruneStageSessionMonitorEntries(
  projectKey: string,
  keep: (parts: { runId: string; stageId: string; sessionId: string }) => boolean
): void {
  for (const key of monitorEntries.keys()) {
    const [keyProject, runId, stageId, sessionId] = key.split('\0')
    if (
      keyProject === projectKey &&
      !keep({ runId: runId!, stageId: stageId!, sessionId: sessionId! })
    ) {
      monitorEntries.delete(key)
    }
  }
}

/** Forgets every entry; a worker restart does this by construction, tests do it explicitly. */
export function clearStageSessionMonitorEntries(): void {
  monitorEntries.clear()
}

/**
 * Records a `scope.worker.waiting` event before the next poll, so the five-minute
 * unanswered-question clock starts when the worker asked, not when a tick noticed.
 * Worker-local only: the run is read to name the stage, never written.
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
  for (const [stageId, stageState] of Object.entries(run.stages)) {
    const binding = stageState.sessions.find(
      (s) => s.sessionId === event.sessionId && s.endedAt === null
    )
    if (!binding) {
      continue
    }
    const prompt: MonitorPrompt = {
      question: event.question,
      options: event.options.map((o) => ({ id: o.id, label: o.label }))
    }
    const entry = ensureStageSessionMonitorEntry({
      projectKey,
      runId: run.runId,
      stageId,
      sessionId: event.sessionId,
      nowMs
    })
    markStageSessionMonitorNeedsInput(entry, nowMs, prompt)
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
