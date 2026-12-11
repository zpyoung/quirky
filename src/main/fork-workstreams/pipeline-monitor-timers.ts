import type { AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import { optionsForStageDecision } from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import type {
  Decision,
  DecisionOption
} from '../../shared/fork-workstreams/workstream-decision-types'
import type {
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
import { buildStageDecisionQuestion } from './pipeline-stage-helpers'
import { isScopedWorkerSession } from './stage-kind-sessions'
import type { WorkstreamPipelineDecisionParams } from './workstream-decisions'

export const UNANSWERED_QUESTION_MS = 5 * 60_000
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

export type TrackedSession = {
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

export type MonitorSessionEvaluationDeps = {
  workstreams: {
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
  }
  decisions: {
    fileForPipeline(
      workstreamId: string,
      params: WorkstreamPipelineDecisionParams
    ): Promise<{ decision: Decision }>
  }
  observeSession: (
    binding: StageSessionBinding
  ) => Promise<ObservedStageSession> | ObservedStageSession
  readPendingPrompt?: (
    sessionId: string
  ) => Promise<PendingPromptInfo | null> | PendingPromptInfo | null
  cancelTurn: (sessionId: string, turnId?: string) => Promise<unknown>
  stopTerminalTurn: (sessionId: string) => Promise<unknown>
  readBindingFingerprint: (
    workstream: Workstream,
    binding: StageSessionBinding
  ) => Promise<string | null>
  emitSignal: (
    workstreamId: string,
    kind: PipelineSignalKind,
    subject: string,
    summary: string
  ) => void
  onSessionEnded: (sessionId: string) => Promise<void>
  onScopedWorkerReturned?: (workstreamId: string, stageId: string, sessionId: string) => void
  onWorkerNeedsInput: (sessionId: string, prompt?: PendingPromptInfo) => void
  onWorkerResolved: (sessionId: string) => void
}

export function createTrackedSession(args: {
  workstreamId: string
  pipelineRunId: string
  stageId: string
  binding: StageSessionBinding
  nowMs: number
  initialFingerprint: string | null
  pending?: { at: number; prompt: PendingPromptInfo | null }
}): TrackedSession {
  return {
    workstreamId: args.workstreamId,
    pipelineRunId: args.pipelineRunId,
    stageId: args.stageId,
    binding: args.binding,
    activeWorkingMs: 0,
    lastTickAt: args.nowMs,
    lastActivityAt: args.nowMs,
    lastFileChangeAt: args.nowMs,
    lastTreeFingerprint: args.initialFingerprint,
    waitingOnUser: args.pending !== undefined,
    waitingObservedAttention: false,
    waitingStartedAt: args.pending?.at ?? null,
    pendingPrompt: args.pending?.prompt ?? null,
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
}

export function markWorkerNeedsInput(
  entry: TrackedSession,
  nowMs: number,
  prompt?: PendingPromptInfo
): void {
  if (!entry.waitingOnUser) {
    entry.waitingOnUser = true
    entry.waitingObservedAttention = false
    entry.waitingStartedAt = nowMs
    entry.unansweredQuestionFiled = false
  }
  if (prompt) {
    entry.pendingPrompt = prompt
  }
}

export function markWorkerResolved(entry: TrackedSession, nowMs: number): void {
  entry.waitingOnUser = false
  entry.waitingObservedAttention = false
  entry.waitingStartedAt = null
  entry.pendingPrompt = null
  entry.unansweredQuestionFiled = false
  entry.lastActivityAt = nowMs
  entry.idleNotified = false
  entry.turnEndedIdleNotified = false
}

export function markSessionActivity(entry: TrackedSession, nowMs: number): void {
  entry.lastActivityAt = nowMs
  entry.idleNotified = false
  entry.turnEndedIdleNotified = false
}

export function resetTrackedSessionTimers(entry: TrackedSession, nowMs: number): void {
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

export function inspectRepeatedFailingCommands(
  emitSignal: MonitorSessionEvaluationDeps['emitSignal'],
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
      emitSignal(
        workstreamId,
        'stage-session-no-progress',
        `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
        `${binding.sessionId} in ${stage.name} repeated failing command "${normalizedCmd}" ${CONSECUTIVE_FAIL_THRESHOLD} times`
      )
    }
  }
}

export async function evaluateTrackedSessionTick(args: {
  deps: MonitorSessionEvaluationDeps
  entry: TrackedSession
  workstream: Workstream
  stage: PipelineStage
  binding: StageSessionBinding
  nowMs: number
}): Promise<void> {
  const { deps, entry, workstream, stage, binding, nowMs } = args
  const run = workstream.pipelineRun!
  const stageState = run.stages[stage.id]
  const scoped = stageState ? isScopedWorkerSession(stage, stageState, binding.sessionId) : false

  const dt = Math.max(0, nowMs - entry.lastTickAt)
  entry.lastTickAt = nowMs

  const obs = await deps.observeSession(binding)
  if (!obs.alive) {
    await deps.onSessionEnded(binding.sessionId)
    return
  }

  if (obs.lastActivityAt && obs.lastActivityAt > entry.lastActivityAt) {
    entry.lastActivityAt = obs.lastActivityAt
    entry.idleNotified = false
  }

  if (obs.status === 'attention') {
    if (!entry.waitingOnUser) {
      deps.onWorkerNeedsInput(binding.sessionId)
    }
    entry.waitingObservedAttention = true
  } else if (obs.status === 'working' && entry.waitingOnUser && entry.waitingObservedAttention) {
    deps.onWorkerResolved(binding.sessionId)
  }

  // 1. Unanswered prompt escalation (5m) runs while waitingOnUser
  if (
    entry.waitingOnUser &&
    entry.waitingStartedAt !== null &&
    !entry.unansweredQuestionFiled &&
    nowMs - entry.waitingStartedAt >= UNANSWERED_QUESTION_MS
  ) {
    entry.unansweredQuestionFiled = true
    const prompt = entry.pendingPrompt ??
      (await deps.readPendingPrompt?.(binding.sessionId)) ?? {
        question: 'Waiting for an answer',
        options: []
      }
    const subject = `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`
    deps.emitSignal(
      workstream.id,
      'stage-question-unanswered',
      subject,
      `${binding.sessionId} in ${stage.name} has an unanswered question (${prompt.question})`
    )
    await deps.decisions.fileForPipeline(workstream.id, {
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
  // a scoped worker's finished turn is audited even while the stage is interactive or paused
  if (scoped) {
    if (obs.status === 'working') {
      entry.turnEndedIdleNotified = false
    } else if (obs.status === 'idle' && obs.hasCompletedTurn && !entry.turnEndedIdleNotified) {
      entry.turnEndedIdleNotified = true
      entry.idleNotified = true
      deps.onScopedWorkerReturned?.(workstream.id, stage.id, binding.sessionId)
    }
  }
  if (stage.interactive || entry.waitingOnUser || hasOpenSessionDecision) {
    return
  }

  // 3. Working vs idle
  if (obs.status === 'working') {
    entry.activeWorkingMs += dt
    entry.turnEndedIdleNotified = false

    if (!entry.idleNotified && nowMs - entry.lastActivityAt >= stage.limits.idleMinutes * 60_000) {
      entry.idleNotified = true
      deps.emitSignal(
        workstream.id,
        'stage-session-idle',
        `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
        `${binding.sessionId} in ${stage.name} has been idle for ${stage.limits.idleMinutes}m`
      )
    }

    inspectRepeatedFailingCommands(deps.emitSignal, workstream.id, stage, binding, entry, obs)
  } else if (
    !scoped &&
    obs.status === 'idle' &&
    obs.hasCompletedTurn &&
    !entry.turnEndedIdleNotified
  ) {
    entry.turnEndedIdleNotified = true
    entry.idleNotified = true
    deps.emitSignal(
      workstream.id,
      'stage-session-idle',
      `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`,
      `${binding.sessionId} turn ended while ${stage.name} stays open`
    )
  }

  // 4. File-change no-progress (work and fix ONLY, never check)
  if (binding.role !== 'check' && !scoped) {
    const fp = await deps.readBindingFingerprint(workstream, binding)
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
          deps.emitSignal(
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
  if (!entry.softLimitNotified && entry.activeWorkingMs >= stage.limits.softMinutes * 60_000) {
    entry.softLimitNotified = true
    deps.emitSignal(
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
          ? deps.cancelTurn(binding.sessionId, obs.turnId ?? undefined)
          : deps.stopTerminalTurn(binding.sessionId))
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
        await deps.decisions.fileForPipeline(workstream.id, {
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
        await deps.workstreams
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
