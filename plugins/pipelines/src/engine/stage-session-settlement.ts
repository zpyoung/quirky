import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import { sha256Hex } from '../store/pipelines-db'
import {
  createStageSessionMonitorState,
  resetStageSessionMonitorTimers,
  type StageSessionSettlementContext
} from './stage-session-monitor-state'
import type {
  StageDecisionRecord,
  StageSessionBinding,
  StageRunState,
  StageSessionMonitorState,
  StageSessionRole
} from './run-state'
import type { PipelineRunStore } from './run-store'
import { ProviderUnavailableError } from './scope-port'
import type { StageLaunchResult } from './stage-launch'
import type { WorkerObservationPort } from './worker-observation-port'

export type StageSessionSettlementDeps = {
  runs: PipelineRunStore
  workerObservation: WorkerObservationPort | null
  /** Starts the replacement agent; the engine resolves cast and the relaunch limit. */
  launchStageWorker: (
    projectKey: string,
    input: {
      runId: string
      stageId: string
      memberKey: string
      role: StageSessionRole
      operationId: string
      relaunchOf?: string | null
    }
  ) => Promise<StageLaunchResult>
  nowMs?: () => number
}

function settlementOperationId(
  runId: string,
  stageId: string,
  sessionId: string,
  kind: string,
  decisionId: string
): string {
  return `mon-settle_${sha256Hex(JSON.stringify([runId, stageId, sessionId, kind, decisionId])).slice(0, 96)}`
}

type LinkedEntry = StageSessionMonitorState

function linkedDecisions(
  state: StageRunState,
  entry: LinkedEntry,
  binding: StageSessionBinding
): StageDecisionRecord[] {
  return state.decisions.filter(
    (d) =>
      d.state === 'settled' &&
      (d.sessionId === binding.sessionId ||
        entry.hardLimitDecisionId === d.decisionId ||
        entry.unansweredDecisionId === d.decisionId ||
        (d.kind === 'stuck-hard-limit' &&
          entry.hardLimitDecisionFiled &&
          entry.hardLimitDecisionId === null))
  )
}

async function launchFreshSession(
  deps: StageSessionSettlementDeps,
  ctx: StageSessionSettlementContext,
  decisionId: string,
  kind: string
): Promise<boolean> {
  const { run, stage, binding, projectKey } = ctx
  try {
    await deps.launchStageWorker(projectKey, {
      runId: run.runId,
      stageId: stage.id,
      memberKey: binding.memberKey!,
      role: binding.role,
      operationId: settlementOperationId(run.runId, stage.id, binding.sessionId, kind, decisionId),
      relaunchOf: binding.sessionId
    })
    return true
  } catch (error) {
    console.error('Could not launch replacement stage worker', binding.sessionId, error)
    return false
  }
}

/**
 * Applies one session's settled monitor decisions, exactly once each: an owner's
 * "continue" resets its timers (launching a fresh session when the hard interrupt had
 * already stopped it), "relaunch" stops the stuck session and launches a replacement
 * under the stage's relaunch limit, and an answered question is forwarded to the worker
 * that asked it. Every action is keyed by the decision ID, so the settlement-event hook
 * and the monitor's reconciliation pass can both run it after a crash without repeating.
 */
export function createStageSessionSettlementReconciler(
  deps: StageSessionSettlementDeps
): (ctx: StageSessionSettlementContext) => Promise<void> {
  return async (ctx) => {
    const { run, stage, state, binding, projectKey } = ctx
    const nowMs = ctx.nowMs
    const entry = state.monitor?.[binding.sessionId]
    if (!entry || !run.lease || !binding.memberKey || !deps.workerObservation) {
      if (entry && !deps.workerObservation) {
        // older Workstreams: timers only, exactly as the monitor's own reset does.
        for (const decision of linkedDecisions(state, entry, binding)) {
          if (
            decision.kind === 'stuck-hard-limit' &&
            decision.optionId === 'continue' &&
            entry.continueResetFor !== decision.decisionId
          ) {
            resetStageSessionMonitorTimers(entry, nowMs)
            entry.continueResetFor = decision.decisionId
          }
        }
      }
      return
    }
    const lease = run.lease
    for (const decision of linkedDecisions(state, entry, binding)) {
      if (decision.kind === 'stuck-hard-limit' && decision.optionId === 'continue') {
        if (entry.continueResetFor === decision.decisionId) {
          continue
        }
        if (entry.hardInterruptEffect === 'session-stopped') {
          const launched = await launchFreshSession(deps, ctx, decision.decisionId, 'continue')
          if (!launched) {
            continue
          }
        }
        resetStageSessionMonitorTimers(entry, nowMs)
        entry.continueResetFor = decision.decisionId
        entry.hardInterruptEffect = null
      } else if (decision.kind === 'stuck-hard-limit' && decision.optionId === 'relaunch') {
        if (entry.relaunchActedFor === decision.decisionId) {
          continue
        }
        let stopped = false
        try {
          const interrupted = await deps.workerObservation.interruptWorker(projectKey, {
            operationId: settlementOperationId(
              run.runId,
              stage.id,
              binding.sessionId,
              'relaunch-stop',
              decision.decisionId
            ),
            leaseId: lease.leaseId,
            token: lease.token,
            scopeId: run.scopeId,
            expectedEpoch: run.scopeEpoch,
            memberKey: binding.memberKey,
            sessionId: binding.sessionId,
            mode: 'stop-session'
          })
          stopped = interrupted.status !== 'refused'
          if (!stopped && interrupted.status === 'refused') {
            console.error(
              'Could not stop stuck stage worker for relaunch',
              binding.sessionId,
              interrupted.reason
            )
          }
        } catch (error) {
          if (error instanceof ProviderUnavailableError) {
            return
          }
          console.error('Could not stop stuck stage worker for relaunch', binding.sessionId, error)
        }
        if (!stopped) {
          continue
        }
        const launched = await launchFreshSession(deps, ctx, decision.decisionId, 'relaunch')
        if (!launched) {
          continue
        }
        resetStageSessionMonitorTimers(entry, nowMs)
        entry.relaunchActedFor = decision.decisionId
        entry.hardInterruptEffect = null
      } else if (decision.kind === 'unanswered-question') {
        if (entry.answerForwardedFor === decision.decisionId) {
          continue
        }
        const label =
          decision.options?.find((o) => o.id === decision.optionId)?.label ??
          entry.pendingOptions.find((o) => o.id === decision.optionId)?.label ??
          null
        const prompt = decision.reply?.trim() || label
        if (prompt) {
          try {
            const answered = await deps.workerObservation.answerWorker(projectKey, {
              operationId: settlementOperationId(
                run.runId,
                stage.id,
                binding.sessionId,
                'answer',
                decision.decisionId
              ),
              leaseId: lease.leaseId,
              token: lease.token,
              scopeId: run.scopeId,
              expectedEpoch: run.scopeEpoch,
              memberKey: binding.memberKey,
              sessionId: binding.sessionId,
              prompt: prompt.slice(0, 8192)
            })
            if (answered.status === 'refused') {
              console.warn(
                'Could not forward answer to stage worker',
                binding.sessionId,
                answered.reason
              )
            }
          } catch (error) {
            console.error('Could not forward answer to stage worker', binding.sessionId, error)
          }
        }
        entry.answerForwardedFor = decision.decisionId
      }
    }
  }
}

/**
 * Settlement-event hook for `worker-scope-events`: runs the reconciler for the session a
 * settled monitor decision named, then saves the result. Safe to run again on a replayed
 * event — every side effect is keyed by the decision ID and marked on the session entry.
 */
export async function applySettledStageSessionDecision(
  deps: StageSessionSettlementDeps,
  projectKey: string,
  event: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>
): Promise<boolean> {
  const run = deps.runs.getActiveRunByScope(projectKey, event.scopeId)
  if (!run || !run.lease) {
    return false
  }
  const stage = run.definition.stages.find((s) =>
    run.stages[s.id]?.decisions.some((d) => d.decisionId === event.decisionId)
  )
  if (!stage) {
    return false
  }
  const state = run.stages[stage.id]!
  const decision = state.decisions.find((d) => d.decisionId === event.decisionId)
  if (!decision || decision.state !== 'settled') {
    return false
  }
  if (decision.kind !== 'stuck-hard-limit' && decision.kind !== 'unanswered-question') {
    return false
  }
  const binding =
    state.sessions.find((s) => s.sessionId === decision.sessionId) ??
    state.sessions.find(
      (s) =>
        state.monitor?.[s.sessionId]?.hardLimitDecisionId === decision.decisionId ||
        state.monitor?.[s.sessionId]?.unansweredDecisionId === decision.decisionId
    )
  if (!binding) {
    return false
  }
  const nowMs = deps.nowMs?.() ?? Date.now()
  state.monitor ??= {}
  if (!state.monitor[binding.sessionId]) {
    state.monitor[binding.sessionId] = createStageSessionMonitorState({
      sessionId: binding.sessionId,
      nowMs,
      initialFingerprint: null
    })
    if (decision.kind === 'stuck-hard-limit') {
      state.monitor[binding.sessionId].hardLimitDecisionFiled = true
      state.monitor[binding.sessionId].hardLimitDecisionId = decision.decisionId
    } else {
      state.monitor[binding.sessionId].unansweredQuestionFiled = true
      state.monitor[binding.sessionId].unansweredDecisionId = decision.decisionId
    }
  }
  // an entry synthesized above links by decision ID; one the monitor made links the same way.
  const entry = state.monitor[binding.sessionId]!
  if (decision.kind === 'stuck-hard-limit' && entry.hardLimitDecisionId === null) {
    entry.hardLimitDecisionFiled = true
    entry.hardLimitDecisionId = decision.decisionId
  }
  if (decision.kind === 'unanswered-question' && entry.unansweredDecisionId === null) {
    entry.unansweredQuestionFiled = true
    entry.unansweredDecisionId = decision.decisionId
  }
  await createStageSessionSettlementReconciler(deps)({
    run,
    stage,
    state,
    binding,
    projectKey,
    nowMs
  })
  // a launch inside the reconciler already committed the run; carry the markers onto
  // the newest saved copy instead of committing over it with a stale revision.
  const latest = deps.runs.getRun(projectKey, run.runId) ?? run
  const latestEntry = latest.stages[stage.id]?.monitor?.[binding.sessionId]
  if (latestEntry && latest !== run) {
    latestEntry.continueResetFor = entry.continueResetFor
    latestEntry.relaunchActedFor = entry.relaunchActedFor
    latestEntry.answerForwardedFor = entry.answerForwardedFor
    latestEntry.hardInterruptEffect = entry.hardInterruptEffect
    latestEntry.hardLimitDecisionFiled = entry.hardLimitDecisionFiled
    latestEntry.hardLimitDecisionId = entry.hardLimitDecisionId
    latestEntry.unansweredQuestionFiled = entry.unansweredQuestionFiled
    latestEntry.unansweredDecisionId = entry.unansweredDecisionId
  }
  const expected = latest.revision
  latest.revision += 1
  latest.updatedAt = new Date(nowMs).toISOString()
  try {
    deps.runs.commitRun(latest, expected)
  } catch (error) {
    console.error('Could not save stage session settlement', run.runId, error)
    return false
  }
  return true
}
