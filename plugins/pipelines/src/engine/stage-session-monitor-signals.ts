import type { ObservedToolCall } from '../contracts/workstreams-scope-worker-observation-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunRecord, StageSessionBinding, StageSessionMonitorState } from './run-state'
import type { PipelineRunStore } from './run-store'
import { fileStageDecision } from './stage-decision-filing'
import type { MonitorDecisionAction, StageSessionMonitorDeps } from './stage-session-monitor-state'

const CONSECUTIVE_FAIL_THRESHOLD = 3
const SEEN_TOOL_CALL_LIMIT = 200

export function operationIdFor(
  runId: string,
  stageId: string,
  sessionId: string,
  kind: string,
  epochKey: string
): string {
  return `mon_${sha256Hex(JSON.stringify([runId, stageId, sessionId, kind, epochKey])).slice(0, 100)}`
}

export function subjectFor(stage: PipelineStage, binding: StageSessionBinding): string {
  return `${stage.id}:${binding.round ?? 0}:${binding.sessionId}`
}

export async function reportMonitorSignal(
  deps: StageSessionMonitorDeps,
  run: PipelineRunRecord,
  kind: string,
  subject: string,
  summary: string,
  operationId: string
): Promise<void> {
  if (!run.lease) {
    return
  }
  try {
    await deps.scope.report(run.projectKey, {
      operationId,
      leaseId: run.lease.leaseId,
      token: run.lease.token,
      scopeId: run.scopeId,
      expectedEpoch: run.scopeEpoch,
      kind,
      summary: summary.slice(0, 2048),
      subject: subject.slice(0, 256),
      mirrorToLiaison: false
    })
  } catch (error) {
    console.error('Could not report stage session monitor signal', run.runId, kind, error)
  }
}

/** A workspace fingerprint from an execution snapshot; folders expose none to compare. */
export async function readFingerprint(
  gates: GateExecutionPorts,
  member: { workspaceId: string; hostId: string },
  projectKey: string
): Promise<string | null> {
  const state = await gates
    .readWorkspaceState({ projectKey, workspaceId: member.workspaceId, hostId: member.hostId })
    .catch(() => null)
  if (!state || state.state !== 'git') {
    return null
  }
  return sha256Hex(JSON.stringify([state.headOid, [...state.dirtyPaths].sort()]))
}

export function inspectRepeatedFailingCommands(
  entry: StageSessionMonitorState,
  toolCalls: readonly ObservedToolCall[] | undefined,
  turnId: string | null,
  emit: (summary: string) => void
): void {
  if (turnId !== entry.lastTurnId) {
    entry.lastTurnId = turnId
    entry.consecutiveFails = null
    entry.seenToolCallIds = []
  }
  for (const call of toolCalls ?? []) {
    if (call.state === 'running' || entry.seenToolCallIds.includes(call.callId)) {
      continue
    }
    entry.seenToolCallIds = [...entry.seenToolCallIds, call.callId].slice(-SEEN_TOOL_CALL_LIMIT)
    const command = call.tool?.trim()
    if (!command) {
      continue
    }
    const failed = call.state === 'failed' || (call.exitCode !== null && call.exitCode !== 0)
    if (!failed) {
      entry.consecutiveFails = null
      continue
    }
    const normalized = command.replace(/\s+/g, ' ')
    const signature = call.signature ?? `${normalized}\0${call.exitCode ?? ''}`
    if (entry.consecutiveFails?.signature === signature) {
      entry.consecutiveFails.count += 1
    } else {
      entry.consecutiveFails = { signature, count: 1 }
    }
    if (entry.consecutiveFails.count >= CONSECUTIVE_FAIL_THRESHOLD && !entry.noProgressNotified) {
      entry.noProgressNotified = true
      emit(
        `repeated failing command "${normalized}" ${CONSECUTIVE_FAIL_THRESHOLD} times (signature ${sha256Hex(signature).slice(0, 12)})`
      )
    }
  }
}

export function persistRun(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  expected: number,
  nowMs: number
): void {
  run.revision += 1
  run.updatedAt = new Date(nowMs).toISOString()
  runs.commitRun(run, expected)
}

/**
 * Files a monitor decision: the filed flag is saved first, then the card is sent through
 * the stage filing path, then the decision's ID is saved on the entry. A filing that is
 * refused clears the flag so the next tick asks again instead of pausing for ever.
 */
export async function fileMonitorDecision(args: {
  deps: StageSessionMonitorDeps
  run: PipelineRunRecord
  expected: number
  stage: PipelineStage
  action: MonitorDecisionAction
  nowMs: number
}): Promise<{ run: PipelineRunRecord; expected: number }> {
  const { deps, stage, action, nowMs } = args
  persistRun(deps.runs, args.run, args.expected, nowMs)
  const fresh = deps.runs.getRun(args.run.projectKey, args.run.runId)
  if (!fresh || fresh.status !== 'running' || fresh.currentStageId !== stage.id) {
    return { run: args.run, expected: args.run.revision }
  }
  let decisionId: string
  try {
    const offered =
      action.kind === 'unanswered-question'
        ? fresh.stages[stage.id]?.monitor?.[action.sessionId]?.pendingOptions.slice(0, 12)
        : undefined
    const pendingOptions = offered && offered.length > 0 ? offered : undefined
    decisionId = await fileStageDecision(
      deps.runs,
      deps.scope,
      fresh,
      stage,
      action.kind,
      action.body,
      [],
      new Date(nowMs).toISOString(),
      pendingOptions
        ? { sessionId: action.sessionId, options: pendingOptions }
        : { sessionId: action.sessionId }
    )
  } catch (error) {
    console.error('Could not file stage session monitor decision', args.run.runId, error)
    const retry = deps.runs.getRun(args.run.projectKey, args.run.runId)
    if (retry) {
      const entry = retry.stages[stage.id]?.monitor?.[action.sessionId]
      if (entry) {
        if (action.kind === 'stuck-hard-limit') {
          entry.hardLimitDecisionFiled = false
          entry.hardLimitDecisionId = null
        } else {
          entry.unansweredQuestionFiled = false
          entry.unansweredDecisionId = null
        }
        persistRun(deps.runs, retry, retry.revision, nowMs)
      }
      return { run: retry, expected: retry.revision }
    }
    return { run: fresh, expected: fresh.revision }
  }
  const recorded = deps.runs.getRun(args.run.projectKey, args.run.runId) ?? fresh
  const entry = recorded.stages[stage.id]?.monitor?.[action.sessionId]
  if (entry) {
    if (action.kind === 'stuck-hard-limit') {
      entry.hardLimitDecisionId = decisionId
    } else {
      entry.unansweredDecisionId = decisionId
    }
    persistRun(deps.runs, recorded, recorded.revision, nowMs)
  }
  if (action.kind === 'stuck-hard-limit') {
    await reportMonitorSignal(
      deps,
      recorded,
      'stage-stuck',
      stage.id,
      `${action.sessionId} in ${stage.name} reached hard limit (${stage.limits.hardMinutes}m)`,
      operationIdFor(
        args.run.runId,
        stage.id,
        action.sessionId,
        'stuck',
        String(entry?.hardLimitEpoch ?? 0)
      )
    )
  }
  return { run: recorded, expected: recorded.revision }
}
