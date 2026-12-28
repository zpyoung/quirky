import type { ScopeObserveWorkerResult } from '../contracts/workstreams-scope-worker-observation-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import type { PipelineRunRecord, StageRunState, StageSessionBinding } from './run-state'
import { ProviderUnavailableError } from './scope-port'
import {
  applySettledTimerResets,
  createStageSessionMonitorState,
  hasOpenSessionDecision,
  markStageSessionMonitorActivity,
  markStageSessionMonitorNeedsInput,
  markStageSessionMonitorResolved,
  reconcileLostFilings,
  UNANSWERED_QUESTION_MS,
  type MonitorDecisionAction,
  type StageSessionMonitorDeps
} from './stage-session-monitor-state'
import {
  fileMonitorDecision,
  inspectRepeatedFailingCommands,
  operationIdFor,
  persistRun,
  readFingerprint,
  reportMonitorSignal,
  subjectFor
} from './stage-session-monitor-signals'

type SessionTickResult = { action: MonitorDecisionAction | null }

async function tickSession(args: {
  deps: StageSessionMonitorDeps
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  binding: StageSessionBinding
  member: { workspaceId: string; hostId: string }
  gates: GateExecutionPorts
  projectKey: string
  nowMs: number
}): Promise<SessionTickResult> {
  const { deps, run, stage, state, binding, member, gates, projectKey, nowMs } = args
  const workerObservation = deps.workerObservation!
  const lease = run.lease!
  state.monitor ??= {}
  let entry = state.monitor[binding.sessionId]
  if (!entry) {
    const initialFingerprint =
      binding.role !== 'check' ? await readFingerprint(gates, member, projectKey) : null
    entry = createStageSessionMonitorState({
      sessionId: binding.sessionId,
      nowMs,
      initialFingerprint
    })
    state.monitor[binding.sessionId] = entry
  }
  reconcileLostFilings(state, entry)
  if (deps.reconcileSettlements) {
    try {
      await deps.reconcileSettlements({ run, stage, state, binding, projectKey, nowMs })
    } catch (error) {
      if (error instanceof ProviderUnavailableError) {
        throw error
      }
      console.error('Could not reconcile stage session settlement', binding.sessionId, error)
    }
  } else {
    applySettledTimerResets(state, entry, nowMs)
  }

  let obs: ScopeObserveWorkerResult
  try {
    obs = await workerObservation.observeWorker(projectKey, {
      leaseId: lease.leaseId,
      token: lease.token,
      scopeId: run.scopeId,
      expectedEpoch: run.scopeEpoch,
      memberKey: binding.memberKey!,
      sessionId: binding.sessionId
    })
  } catch (error) {
    if (error instanceof ProviderUnavailableError) {
      throw error
    }
    console.error('Could not observe stage worker', binding.sessionId, error)
    entry.lastTickAt = nowMs
    return { action: null }
  }
  if (obs.status === 'refused') {
    entry.lastTickAt = nowMs
    console.warn('Worker observation refused for', binding.sessionId, obs.code, obs.reason)
    return { action: null }
  }
  if (obs.status === 'unavailable') {
    // unprovable time is not counted, so a remote or unseen worker never trips a limit.
    entry.lastTickAt = nowMs
    return { action: null }
  }

  const dt = Math.max(0, nowMs - entry.lastTickAt)
  entry.lastTickAt = nowMs
  if (obs.lastActivityAt !== null && obs.lastActivityAt > entry.lastActivityAt) {
    entry.lastActivityAt = obs.lastActivityAt
    entry.idleNotified = false
  }
  if (obs.state !== entry.observedState) {
    if (obs.state === 'working') {
      entry.seenWorking = true
      markStageSessionMonitorActivity(entry, nowMs)
    }
    entry.observedState = obs.state
  }
  if (obs.state === 'attention') {
    if (!entry.waitingOnUser) {
      markStageSessionMonitorNeedsInput(entry, nowMs, obs.pendingPrompt)
    } else if (obs.pendingPrompt) {
      entry.pendingQuestion = obs.pendingPrompt.question
      entry.pendingOptions = obs.pendingPrompt.options
    }
    entry.waitingObservedAttention = true
  } else if (obs.state === 'working' && entry.waitingOnUser && entry.waitingObservedAttention) {
    markStageSessionMonitorResolved(entry, nowMs)
  }
  if (obs.state === 'ended') {
    // the scope.worker.ended proof in Workstreams owns ending the binding, not a poll.
    return { action: null }
  }

  const subject = subjectFor(stage, binding)
  // 1. Unanswered prompt escalation runs while waiting, before any pause.
  if (
    entry.waitingOnUser &&
    entry.waitingStartedAt !== null &&
    !entry.unansweredQuestionFiled &&
    !state.decisions.some((d) => d.state === 'pending') &&
    nowMs - entry.waitingStartedAt >= UNANSWERED_QUESTION_MS
  ) {
    entry.unansweredQuestionFiled = true
    const question = entry.pendingQuestion ?? obs.pendingPrompt?.question ?? 'Waiting for an answer'
    await reportMonitorSignal(
      deps,
      run,
      'stage-question-unanswered',
      subject,
      `${binding.sessionId} in ${stage.name} has an unanswered question (${question})`,
      operationIdFor(
        run.runId,
        stage.id,
        binding.sessionId,
        'unanswered',
        String(entry.waitingStartedAt)
      )
    )
    return {
      action: {
        kind: 'unanswered-question',
        body: `${binding.sessionId} asks: ${question}`,
        sessionId: binding.sessionId
      }
    }
  }

  // 2. Per-session pause: interactive stages, an open question, a saved filing, or this
  // session's own escalation card pause only this session; siblings keep counting.
  if (
    stage.interactive ||
    entry.waitingOnUser ||
    state.filing ||
    hasOpenSessionDecision(state, entry)
  ) {
    return { action: null }
  }

  // 3. Working and idle.
  if (obs.state === 'working') {
    entry.activeWorkingMs += dt
    entry.seenWorking = true
    entry.turnEndedIdleNotified = false
    if (!entry.idleNotified && nowMs - entry.lastActivityAt >= stage.limits.idleMinutes * 60_000) {
      entry.idleNotified = true
      await reportMonitorSignal(
        deps,
        run,
        'stage-session-idle',
        subject,
        `${binding.sessionId} in ${stage.name} has been idle for ${stage.limits.idleMinutes}m`,
        operationIdFor(run.runId, stage.id, binding.sessionId, 'idle', String(entry.lastActivityAt))
      )
    }
    inspectRepeatedFailingCommands(entry, obs.toolCalls, obs.turnId, (detail) => {
      void reportMonitorSignal(
        deps,
        run,
        'stage-session-no-progress',
        subject,
        `${binding.sessionId} in ${stage.name} ${detail}`,
        operationIdFor(
          run.runId,
          stage.id,
          binding.sessionId,
          'repeated-fail',
          `${entry.lastTurnId ?? ''}:${entry.consecutiveFails?.signature ?? ''}`
        )
      )
    })
  } else if (
    obs.state === 'idle' &&
    (obs.hasCompletedTurn === true || entry.seenWorking) &&
    !entry.turnEndedIdleNotified
  ) {
    entry.turnEndedIdleNotified = true
    entry.idleNotified = true
    await reportMonitorSignal(
      deps,
      run,
      'stage-session-idle',
      subject,
      `${binding.sessionId} turn ended while ${stage.name} stays open`,
      operationIdFor(
        run.runId,
        stage.id,
        binding.sessionId,
        'turn-idle',
        String(entry.lastActivityAt)
      )
    )
  }

  // 4. File-change no-progress (work and fix only, never check).
  if (binding.role !== 'check') {
    const fingerprint = await readFingerprint(gates, member, projectKey)
    if (fingerprint !== null) {
      if (entry.lastTreeFingerprint !== null && fingerprint !== entry.lastTreeFingerprint) {
        entry.lastTreeFingerprint = fingerprint
        entry.lastFileChangeAt = nowMs
        entry.noProgressNotified = false
      } else {
        if (entry.lastTreeFingerprint === null) {
          entry.lastTreeFingerprint = fingerprint
        }
        if (
          !entry.noProgressNotified &&
          nowMs - entry.lastFileChangeAt >= stage.limits.noProgressMinutes * 60_000
        ) {
          entry.noProgressNotified = true
          await reportMonitorSignal(
            deps,
            run,
            'stage-session-no-progress',
            subject,
            `${binding.sessionId} in ${stage.name} made no file changes for ${stage.limits.noProgressMinutes}m`,
            operationIdFor(
              run.runId,
              stage.id,
              binding.sessionId,
              'no-progress',
              String(entry.lastFileChangeAt)
            )
          )
        }
      }
    }
  }

  // 5. Soft and hard limits.
  if (!entry.softLimitNotified && entry.activeWorkingMs >= stage.limits.softMinutes * 60_000) {
    entry.softLimitNotified = true
    await reportMonitorSignal(
      deps,
      run,
      'stage-session-over-budget',
      subject,
      `${binding.sessionId} in ${stage.name} exceeded soft limit (${stage.limits.softMinutes}m)`,
      operationIdFor(run.runId, stage.id, binding.sessionId, 'soft', String(entry.hardLimitEpoch))
    )
  }
  if (
    (!entry.hardLimitInterruptSucceeded || !entry.hardLimitDecisionFiled) &&
    entry.activeWorkingMs >= stage.limits.hardMinutes * 60_000 &&
    !state.decisions.some((d) => d.state === 'pending')
  ) {
    let interruptError: string | null = null
    if (!entry.hardLimitInterruptSucceeded) {
      try {
        const interrupted = await workerObservation.interruptWorker(projectKey, {
          operationId: operationIdFor(
            run.runId,
            stage.id,
            binding.sessionId,
            'interrupt',
            String(entry.hardLimitEpoch)
          ),
          leaseId: lease.leaseId,
          token: lease.token,
          scopeId: run.scopeId,
          expectedEpoch: run.scopeEpoch,
          memberKey: binding.memberKey!,
          sessionId: binding.sessionId,
          mode: 'cancel-turn',
          turnId: obs.turnId
        })
        if (interrupted.status === 'refused') {
          interruptError = interrupted.reason
        } else {
          entry.hardLimitInterruptSucceeded = true
          entry.hardInterruptEffect =
            interrupted.status === 'interrupted' ? interrupted.effect : 'session-stopped'
        }
      } catch (error) {
        if (error instanceof ProviderUnavailableError) {
          throw error
        }
        interruptError = error instanceof Error ? error.message : String(error)
      }
    }
    if (!entry.hardLimitDecisionFiled) {
      entry.hardLimitDecisionFiled = true
      const note = interruptError === null ? '' : ` (interrupt failed: ${interruptError})`
      return {
        action: {
          kind: 'stuck-hard-limit',
          body: `Session ${binding.sessionId} in ${stage.name} reached the ${stage.limits.hardMinutes}m hard limit: continue, relaunch fresh, skip, or stop?${note}`,
          sessionId: binding.sessionId
        }
      }
    }
  }
  return { action: null }
}

async function tickRun(
  deps: StageSessionMonitorDeps,
  projectKey: string,
  runId: string,
  deadline: number
): Promise<void> {
  const nowMs = deps.nowMs?.() ?? Date.now()
  let run = deps.runs.getRun(projectKey, runId)
  if (!run || run.status !== 'running' || !run.currentStageId || !run.lease) {
    return
  }
  const stage = run.definition.stages.find((s) => s.id === run!.currentStageId)
  if (!stage) {
    return
  }
  let state = run.stages[stage.id]
  if (!state) {
    return
  }
  const fetched = await deps.scope.get(projectKey, run.scopeId).catch((error: unknown) => {
    console.error('Could not read scope for stage session monitor', runId, error)
    return null
  })
  if (!fetched?.found) {
    return
  }
  const members = new Map(fetched.snapshot.members.map((m) => [m.memberKey, m]))
  const gates = scopeGateExecution(run, deps.gates)
  let expected = run.revision
  let dirty = false
  const live = new Set(state.sessions.filter((s) => s.endedAt === null).map((s) => s.sessionId))
  if (state.monitor) {
    for (const sessionId of Object.keys(state.monitor)) {
      if (!live.has(sessionId)) {
        delete state.monitor[sessionId]
        dirty = true
      }
    }
  }
  for (const binding of state.sessions) {
    if (Date.now() >= deadline) {
      break
    }
    if (binding.endedAt !== null || !binding.memberKey) {
      continue
    }
    const member = members.get(binding.memberKey)
    if (!member) {
      continue
    }
    const result = await tickSession({
      deps,
      run,
      stage,
      state,
      binding,
      member,
      gates,
      projectKey,
      nowMs: deps.nowMs?.() ?? nowMs
    })
    dirty = true
    if (!result.action) {
      // a reconciliation launch commits the run itself; carry this session's markers
      // onto the newest copy and tick on from there.
      const latest = deps.runs.getRun(projectKey, runId)
      if (latest && latest.revision !== run.revision) {
        const acted = state.monitor?.[binding.sessionId]
        run = latest
        expected = run.revision
        state = run.stages[stage.id]!
        dirty = false
        if (!state) {
          return
        }
        const freshEntry = acted ? state.monitor?.[binding.sessionId] : undefined
        if (acted && freshEntry) {
          freshEntry.continueResetFor = acted.continueResetFor
          freshEntry.relaunchActedFor = acted.relaunchActedFor
          freshEntry.answerForwardedFor = acted.answerForwardedFor
          freshEntry.hardInterruptEffect = acted.hardInterruptEffect
          dirty = true
        }
      }
    }
    if (result.action) {
      const filed = await fileMonitorDecision({
        deps,
        run,
        expected,
        stage,
        action: result.action,
        nowMs: deps.nowMs?.() ?? nowMs
      })
      run = filed.run
      expected = filed.expected
      const nextStage = run.definition.stages.find((s) => s.id === run!.currentStageId)
      const nextState = nextStage ? run.stages[nextStage.id] : undefined
      if (!nextStage || !nextState || nextStage.id !== stage.id) {
        return
      }
      state = nextState
      dirty = false
    }
  }
  if (dirty) {
    persistRun(deps.runs, run, expected, deps.nowMs?.() ?? nowMs)
  }
}

/**
 * One monitor pass over a project's running runs: soft and hard limits, idle and
 * no-progress signals, unanswered-question escalation, per-session pauses and the
 * owner-continue timer reset, for the current stage's live sessions only. The pass is
 * a no-op without a worker-observation provider, so older Workstreams simply never tick.
 */
export async function tickStageSessionMonitors(
  deps: StageSessionMonitorDeps,
  projectKey: string,
  deadline: number
): Promise<void> {
  if (!deps.workerObservation) {
    return
  }
  for (const runId of deps.runs.listRunningRunIds(projectKey)) {
    if (Date.now() >= deadline) {
      return
    }
    try {
      await tickRun(deps, projectKey, runId, deadline)
    } catch (error) {
      if (error instanceof ProviderUnavailableError) {
        return
      }
      console.error('Stage session monitor tick failed', runId, error)
    }
  }
}
