import type { ObservedToolCall } from '../contracts/workstreams-scope-worker-observation-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunRecord, StageSessionBinding } from './run-state'
import { fileStageDecision } from './stage-decision-filing'
import type {
  MonitorDecisionAction,
  StageSessionMonitorDeps,
  StageSessionMonitorState
} from './stage-session-monitor-state'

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

/**
 * Files a monitor decision through the stage filing path and links the entry to the
 * card it filed. Filing saves the request on the run before it is sent (the real change
 * that needs the run revision); the entry itself stays worker-local. A refused filing
 * clears the filed flag so the next tick asks again instead of pausing for ever.
 */
export async function fileMonitorDecision(args: {
  deps: StageSessionMonitorDeps
  run: PipelineRunRecord
  stage: PipelineStage
  action: MonitorDecisionAction
  entry: StageSessionMonitorState
  nowMs: number
}): Promise<string | null> {
  const { deps, run, stage, action, entry, nowMs } = args
  let decisionId: string
  try {
    const offered =
      action.kind === 'unanswered-question' ? entry.pendingOptions.slice(0, 12) : undefined
    const pendingOptions = offered && offered.length > 0 ? offered : undefined
    decisionId = await fileStageDecision(
      deps.runs,
      deps.scope,
      run,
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
    console.error('Could not file stage session monitor decision', run.runId, error)
    if (action.kind === 'stuck-hard-limit') {
      entry.hardLimitDecisionFiled = false
      entry.hardLimitDecisionId = null
    } else {
      entry.unansweredQuestionFiled = false
      entry.unansweredDecisionId = null
    }
    return null
  }
  if (action.kind === 'stuck-hard-limit') {
    entry.hardLimitDecisionId = decisionId
    await reportMonitorSignal(
      deps,
      run,
      'stage-stuck',
      stage.id,
      `${action.sessionId} in ${stage.name} reached hard limit (${stage.limits.hardMinutes}m)`,
      operationIdFor(run.runId, stage.id, action.sessionId, 'stuck', String(entry.hardLimitEpoch))
    )
  } else {
    entry.unansweredDecisionId = decisionId
  }
  return decisionId
}
