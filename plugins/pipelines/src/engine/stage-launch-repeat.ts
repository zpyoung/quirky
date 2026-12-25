import type { ScopeStartWorkerResult } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { askAboutRefusedCopies, checkLaunchCopies, holdGivenUpStart } from './launch-copies'
import { sentReportId, withReportId } from './reviewer-report-id'
import type { PipelineRunRecord, StageRunState } from './run-state'
import { bindStageSession, recordAuthor, startedLaunch } from './stage-launch-binding'
import {
  givenUpIntent,
  launchAuthor,
  STAGE_LAUNCH,
  unresolvedStageLaunch,
  type StageLaunchIntent
} from './stage-launch-intent'
import {
  unmovedRun,
  type FiledLaunchDecision,
  type StageLaunchDeps
} from './stage-launch-preparation'
import { startOf } from './unconfirmed-start'

type AskDeps = Pick<StageLaunchDeps, 'runs' | 'scope' | 'handoffs' | 'nowIso'>
type StartedWorker = Extract<ScopeStartWorkerResult, { status: 'started' }>

/** Sends a saved launch. Workstreams answers a repeat with the session it already has. */
export function sendLaunch(
  { runs, scope, nowIso }: Omit<AskDeps, 'handoffs'>,
  run: PipelineRunRecord,
  { request }: StageLaunchIntent
): Promise<ScopeStartWorkerResult> {
  if (!run.lease) {
    throw new Error('missing_scope_lease')
  }
  const reportId = sentReportId(runs, run, request, nowIso())
  return scope.startWorker(run.projectKey, {
    ...request,
    prompt: reportId ? withReportId(request.prompt, reportId) : request.prompt,
    expectedMembershipRevision: run.membershipRevision,
    leaseId: run.lease.leaseId,
    token: run.lease.token
  })
}

/** Null when this ask got no session, which says nothing about the asks before it. */
async function repeatLaunch(
  deps: AskDeps,
  run: PipelineRunRecord,
  intent: StageLaunchIntent
): Promise<StartedWorker | null> {
  let failure: { code: string; reason: string }
  try {
    const answer = await sendLaunch(deps, run, intent)
    if (answer.status === 'started') {
      return answer
    }
    failure = answer
  } catch (error) {
    failure = {
      code: 'no_answer',
      reason: error instanceof Error ? error.message : String(error)
    }
  }
  deps.runs.settleEffect(run.projectKey, {
    operationId: intent.request.operationId,
    kind: STAGE_LAUNCH,
    status: 'unknown',
    result: { code: failure.code, reason: failure.reason.slice(0, 512) }
  })
  return null
}

/** A card may already ask whether to replace the agent, and then its answer decides that. */
function asksOwner(state: StageRunState | undefined): boolean {
  return !!state && (!!state.filing || state.decisions.some((card) => card.state === 'pending'))
}

/**
 * Asks at once for a start with a handoff that its own agent has just named, so the hand-over can
 * count without leaving behind an agent that nothing can stop.
 */
export async function confirmReportedStart(
  deps: AskDeps,
  run: PipelineRunRecord,
  stage: PipelineStage
): Promise<void> {
  const state = run.stages[stage.id]
  const intent = stageUsesHandoffs(stage)
    ? unresolvedStageLaunch(deps.runs, run, stage.id)?.intent
    : null
  if (!intent || !state?.startingHandoff) {
    return
  }
  state.startingHandoff.reported = true
  deps.runs.commitRun(run, run.revision)
  if (asksOwner(state)) {
    return
  }
  if ((await checkLaunchCopies(deps, run, intent)) !== 'allowed') {
    return
  }
  // reading the copies gave others time to answer this start or give it up.
  const latest = deps.runs.getRun(run.projectKey, run.runId)
  if (!latest || !startOf(latest, intent) || asksOwner(latest.stages[stage.id])) {
    return
  }
  const started = await repeatLaunch(deps, latest, intent)
  if (started && !asksOwner(deps.runs.getRun(run.projectKey, run.runId)?.stages[stage.id])) {
    bindStageSession(deps, run.projectKey, stage, intent, started)
  }
}

/**
 * Asks once more for every start this run gave up, before another agent is started: Workstreams
 * stops the earlier agent then, but only one it has on record. Without an answer the next start waits,
 * unless the owner was told that an agent may have to be closed by hand. They are asked when its exact
 * copies keep it from being asked for: at once if one was refused, or after a few tries if none was.
 */
export async function settleGivenUpStarts(
  deps: AskDeps,
  run: PipelineRunRecord,
  current: PipelineStage
): Promise<FiledLaunchDecision | null> {
  const { projectKey, runId } = run
  for (const [stageId, { givenUpStart }] of Object.entries(run.stages)) {
    if (!givenUpStart) {
      continue
    }
    const { launch, ownerTold } = givenUpStart
    const saved = deps.runs.readEffect(projectKey, launch, STAGE_LAUNCH)
    const intent = givenUpIntent(deps.runs, projectKey, givenUpStart)
    const copies = intent ? await checkLaunchCopies(deps, run, intent) : 'allowed'
    if (intent && copies !== 'allowed' && !ownerTold) {
      const ask = copies === 'refused' ? askAboutRefusedCopies : holdGivenUpStart
      return ask(deps, run, current, intent)
    }
    unmovedRun(deps.runs, run, current)
    const started = intent && copies === 'allowed' ? await repeatLaunch(deps, run, intent) : null
    if (intent && !started && !ownerTold) {
      throw new Error('stage_launch_held:unknown')
    }
    const latest = deps.runs.getRun(projectKey, runId)
    const left = latest?.stages[stageId]?.givenUpStart
    if (!latest || left?.launch !== launch) {
      continue
    }
    left.settled = true
    const author = launchAuthor(saved)
    if (author) {
      recordAuthor(latest, author, started?.sessionId)
    }
    const settle =
      started && intent ? startedLaunch(intent, started.sessionId, 'superseded') : undefined
    deps.runs.commitRun(latest, latest.revision, { settle })
  }
  return null
}
