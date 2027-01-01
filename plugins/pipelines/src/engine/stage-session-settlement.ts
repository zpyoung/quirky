import type { ScopeEvent } from '../contracts/workstreams-scope-v1'
import { sha256Hex } from '../store/pipelines-db'
import {
  ensureStageSessionMonitorEntry,
  peekStageSessionMonitorEntry,
  resetStageSessionMonitorTimers,
  type StageSessionMonitorState,
  type StageSessionSettlementContext
} from './stage-session-monitor-state'
import type { StageDecisionRecord, StageSessionBinding, StageSessionRole } from './run-state'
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

function linkedDecisions(
  decisions: StageDecisionRecord[],
  entry: StageSessionMonitorState,
  binding: StageSessionBinding
): StageDecisionRecord[] {
  const linked = decisions.filter(
    (d) =>
      d.state === 'settled' &&
      (d.sessionId === binding.sessionId ||
        entry.hardLimitDecisionId === d.decisionId ||
        entry.unansweredDecisionId === d.decisionId ||
        (d.kind === 'stuck-hard-limit' &&
          entry.hardLimitDecisionFiled &&
          entry.hardLimitDecisionId === null))
  )
  // `entry` remembers one answer of each kind, so an older one would look new again.
  return linked.filter((d, index) => !linked.slice(index + 1).some(({ kind }) => kind === d.kind))
}

/**
 * Workstreams reports no end that this run asked for, so the run records it. The revision stays, as
 * for any ended session, so a check that is running still counts.
 */
function saveStoppedSession(
  runs: PipelineRunStore,
  { run, stage, binding, projectKey, nowMs }: StageSessionSettlementContext
): void {
  const latest = runs.getRun(projectKey, run.runId)
  const stopped = latest?.stages[stage.id]?.sessions.find(
    (session) => session.sessionId === binding.sessionId && session.endedAt === null
  )
  if (latest?.status !== 'running' || !stopped) {
    return
  }
  stopped.endedAt = new Date(nowMs).toISOString()
  stopped.outcome = 'stopped'
  runs.commitRun(latest, latest.revision)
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
    const { run, stage, decisions, entry, binding, projectKey } = ctx
    const nowMs = ctx.nowMs
    if (!run.lease || !binding.memberKey || !deps.workerObservation) {
      if (!deps.workerObservation) {
        // older Workstreams: timers only, exactly as the monitor's own reset does.
        for (const decision of linkedDecisions(decisions, entry, binding)) {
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
    const { sessions } = run.stages[stage.id]!
    if (sessions.some(({ relaunchOf }) => relaunchOf === binding.sessionId)) {
      // the saved replacement is the proof, because `entry` is lost when this worker restarts.
      saveStoppedSession(deps.runs, ctx)
      return
    }
    const lease = run.lease
    for (const decision of linkedDecisions(decisions, entry, binding)) {
      if (decision.kind === 'stuck-hard-limit' && decision.optionId === 'continue') {
        if (entry.continueResetFor === decision.decisionId) {
          continue
        }
        if (entry.hardInterruptEffect === 'session-stopped') {
          const launched = await launchFreshSession(deps, ctx, decision.decisionId, 'continue')
          if (!launched) {
            continue
          }
          saveStoppedSession(deps.runs, ctx)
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
        saveStoppedSession(deps.runs, ctx)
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
    state.sessions.find((s) => {
      const linked = peekStageSessionMonitorEntry(projectKey, run.runId, stage.id, s.sessionId)
      return (
        linked?.hardLimitDecisionId === decision.decisionId ||
        linked?.unansweredDecisionId === decision.decisionId
      )
    })
  if (!binding) {
    return false
  }
  const nowMs = deps.nowMs?.() ?? Date.now()
  const entry = ensureStageSessionMonitorEntry({
    projectKey,
    runId: run.runId,
    stageId: stage.id,
    sessionId: binding.sessionId,
    nowMs
  })
  if (decision.kind === 'stuck-hard-limit') {
    entry.hardLimitDecisionFiled = true
    entry.hardLimitDecisionId = decision.decisionId
  } else {
    entry.unansweredQuestionFiled = true
    entry.unansweredDecisionId = decision.decisionId
  }
  await createStageSessionSettlementReconciler(deps)({
    run,
    stage,
    decisions: state.decisions,
    entry,
    binding,
    projectKey,
    nowMs
  })
  return true
}
