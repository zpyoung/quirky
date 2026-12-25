import type { PipelineStage } from '../domain/pipeline-schema'
import { stageHandoff, stageUsesHandoffs } from '../domain/stage-sides'
import type { WorkerAttempt } from '../replay/run-evidence'
import type { EffectSettlement } from './effect-receipt-rows'
import { askAboutRefusedCopies, checkLaunchCopies, COPIES_UNCONFIRMED } from './launch-copies'
import { sentReportId } from './reviewer-report-id'
import type { PipelineRunRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'
import {
  bindStageSession,
  settledLaunchResult,
  type SessionLaunchResult
} from './stage-launch-binding'
import {
  decideStageLaunch,
  launchRound,
  STAGE_LAUNCH,
  unresolvedStageLaunch,
  type StageLaunchIntent
} from './stage-launch-intent'
import { sendLaunch, settleGivenUpStarts } from './stage-launch-repeat'
import {
  fileLaunchDecision,
  prepareStageLaunch,
  readMemberWorkspace,
  unmovedRun,
  type StageLaunchDeps,
  type StageLaunchInput
} from './stage-launch-preparation'
import {
  countAsk,
  releaseRefusedStart,
  saveStart,
  START_ASK_LIMIT,
  startOf,
  unconfirmedStartBody,
  unreadableStartBody
} from './unconfirmed-start'

export type StageLaunchResult =
  | SessionLaunchResult
  | { status: 'decision-filed'; decisionId: string }
  | { status: 'kept' }

/**
 * Starts one agent on the current stage. The launch intent is the only record of what was asked and
 * whether it was answered. A stage with a handoff adds what it does without an answer.
 */
export async function launchStageWorkerForRun(
  deps: StageLaunchDeps,
  projectKey: string,
  initial: PipelineRunRecord,
  stage: PipelineStage,
  input: StageLaunchInput
): Promise<StageLaunchResult> {
  if (initial.currentStageId !== stage.id || !initial.lease) {
    throw new Error('stage_not_current')
  }
  const fetched = await deps.scope.get(projectKey, initial.scopeId).catch((error: unknown) => {
    throw new Error(`scope_unreachable:${error instanceof Error ? error.message : String(error)}`)
  })
  if (!fetched.found || fetched.snapshot.lifecycleEpoch !== initial.scopeEpoch) {
    throw new Error('stale_scope_epoch')
  }
  const member = fetched.snapshot.members.find((m) => m.memberKey === input.memberKey)
  const checkpoint =
    member && !stageHandoff(stage, input.role) && deps.runs.replay.keepsContent(projectKey)
      ? await readMemberWorkspace(deps, initial, member)
      : null
  // starting an agent ends the run's earlier one, so never start one for a run that has moved.
  let run = unmovedRun(deps.runs, initial, stage)

  const usesHandoffs = stageUsesHandoffs(stage)
  const open = unresolvedStageLaunch(deps.runs, run, stage.id)
  if (open && !open.intent) {
    if (usesHandoffs) {
      return askOwner(deps, run, stage, unreadableStartBody(stage))
    }
    throw new Error('stage_launch_held:unknown')
  }
  const unresolved = open?.intent
  // a check never reuses the author's unanswered launch, or the reverse.
  let intent: StageLaunchIntent | undefined =
    unresolved?.request.role === input.role && unresolved.request.memberKey === input.memberKey
      ? unresolved
      : undefined
  let attempt: WorkerAttempt | undefined
  let steering: string[] = []
  if (!intent) {
    if (!member) {
      throw new Error('member_not_in_scope')
    }
    const held = await settleGivenUpStarts(deps, run, stage)
    if (held) {
      return held
    }
    run = unmovedRun(deps.runs, run, stage)
    const prepared = await prepareStageLaunch(deps, run, stage, input, member, checkpoint)
    if (prepared.status !== 'ready') {
      return prepared
    }
    ;({ intent, attempt, steering } = prepared)
    // reading what a handoff passes on gave other callers time to move the run.
    run = unmovedRun(deps.runs, run, stage)
  }

  const { operationId } = intent.request
  const already = settledLaunchResult(deps.runs, projectKey, intent)
  if (already) {
    return already
  }
  const stored = deps.runs.readEffect(projectKey, operationId, STAGE_LAUNCH)
  const decision = decideStageLaunch(stored, intent.identity)
  if (decision !== 'execute') {
    throw new Error(`stage_launch_held:${decision}`)
  }
  if (attempt) {
    // saved with the launch, so sending it again is still the same attempt.
    const attemptKey = deps.runs.replay.recordAttempt(run, stage, attempt, deps.nowIso())
    intent = { ...intent, attemptKey }
  }
  const mayHaveStarted = stored?.status === 'executing' || stored?.status === 'unknown'
  let before: ReturnType<typeof saveStart> | undefined
  if (!usesHandoffs) {
    deps.runs.beginEffect(projectKey, operationId, STAGE_LAUNCH, intent)
  } else if (mayHaveStarted) {
    countAsk(deps.runs, run, stage.id)
  } else {
    const nowIso = deps.nowIso()
    const reportId = sentReportId(deps.runs, run, intent.request, nowIso)
    before = saveStart(deps.runs, run, intent, { steering, reportId, nowIso })
  }
  if (mayHaveStarted && intent.copies?.length) {
    const held = await heldByCopies(deps, run, stage, intent)
    if (held) {
      return held
    }
    run = unmovedRun(deps.runs, run, stage)
  }
  const settlement = (
    status: 'failed' | 'unknown',
    code: string,
    reason: string
  ): EffectSettlement => ({
    operationId,
    kind: STAGE_LAUNCH,
    status,
    result: { code, reason: reason.slice(0, 512) }
  })

  let started: Awaited<ReturnType<WorkstreamsScopePort['startWorker']>>
  try {
    started = await sendLaunch(deps, run, intent)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    deps.runs.settleEffect(projectKey, settlement('unknown', 'no_answer', reason))
    const concluded = await concludeWithoutAnswer(deps, run, stage, intent, reason)
    if (concluded) {
      return concluded
    }
    throw error
  }
  if (started.status === 'started') {
    return bindStageSession(deps, projectKey, stage, intent, started)
  }

  // a refusal says nothing about another ask, before this one or beside it, that got no answer.
  const start = startOf(deps.runs.getRun(projectKey, run.runId), intent)
  const isOnlyAsk = usesHandoffs ? start?.asks === 1 && !start.reported : true
  const isProvenUnstarted = !mayHaveStarted && isOnlyAsk
  const refusal = settlement(isProvenUnstarted ? 'failed' : 'unknown', started.code, started.reason)
  if (isProvenUnstarted && before) {
    releaseRefusedStart(deps.runs, run, intent, before, refusal)
  } else {
    deps.runs.settleEffect(projectKey, refusal)
  }
  const concluded = await concludeWithoutAnswer(deps, run, stage, intent, started.reason)
  if (concluded) {
    return concluded
  }
  if (isProvenUnstarted && intent.attemptKey) {
    deps.runs.replay.recordRefusedLaunch(
      run,
      stage,
      { ...intent.request, attempt: intent.attempts + 1, round: launchRound(intent) },
      intent.attemptKey,
      started.code,
      deps.nowIso()
    )
  }
  throw new Error(`worker_start_refused:${started.code}: ${started.reason}`)
}

/** What a repeat comes to when it isn't sent, or null while its exact copies are still allowed. */
async function heldByCopies(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  intent: StageLaunchIntent
): Promise<StageLaunchResult | null> {
  const copies = await checkLaunchCopies(deps, run, intent)
  // another ask may have been answered while the copies were read.
  const answered = settledLaunchResult(deps.runs, run.projectKey, intent)
  if (answered || copies === 'allowed') {
    return answered
  }
  if (copies === 'refused') {
    return askAboutRefusedCopies(deps, run, stage, intent)
  }
  deps.runs.settleEffect(run.projectKey, {
    operationId: intent.request.operationId,
    kind: STAGE_LAUNCH,
    status: 'unknown',
    result: { code: 'copies_unconfirmed', reason: COPIES_UNCONFIRMED }
  })
  const concluded = await concludeWithoutAnswer(deps, run, stage, intent, COPIES_UNCONFIRMED)
  if (concluded) {
    return concluded
  }
  throw new Error('stage_launch_held:copies_unconfirmed')
}

/** What a launch comes to although this ask of it got no session, or null while it is to be asked again. */
async function concludeWithoutAnswer(
  deps: StageLaunchDeps,
  asked: PipelineRunRecord,
  stage: PipelineStage,
  intent: StageLaunchIntent,
  reason: string
): Promise<StageLaunchResult | null> {
  // a second send of this launch may have been answered while this one waited.
  const answered = settledLaunchResult(deps.runs, asked.projectKey, intent)
  if (answered) {
    return answered
  }
  const run = deps.runs.getRun(asked.projectKey, asked.runId)
  const start = startOf(run, intent)
  if (!run || !start || start.asks < START_ASK_LIMIT) {
    return null
  }
  const body = unconfirmedStartBody(stage, reason, start.reported === true)
  return askOwner(deps, asked, stage, body)
}

function askOwner(
  deps: StageLaunchDeps,
  run: PipelineRunRecord,
  stage: PipelineStage,
  body: string
): Promise<StageLaunchResult> {
  return fileLaunchDecision(deps, run, stage, 'handoff-paused', body, ['start_not_confirmed'])
}
