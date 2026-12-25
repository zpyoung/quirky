import type { PipelineStage } from '../domain/pipeline-schema'
import { attemptKey } from '../replay/stage-records'
import { reportKey } from './reviewer-report-id'
import type { PipelineRunRecord, StageRunState, StageSessionRole } from './run-state'
import type { EffectSettlement, PipelineRunStore } from './run-store'
import { launchRound, STAGE_LAUNCH, type StageLaunchIntent } from './stage-launch-intent'

/** Asks of one start, about a minute apart, before it is settled without an answer. */
export const START_ASK_LIMIT = 5

const UNNAMED_SESSION = 'unconfirmed:'

type StartingHandoff = NonNullable<StageRunState['startingHandoff']>
/** What saving a start changes on its stage, to be put back if the start is refused. */
type BeforeStart = Pick<StageRunState, 'round' | 'declaredTest' | 'lockedTest'>

/** Whether an agent reported although no answer ever named its session. */
export function isUnnamedSession(sessionId: string): boolean {
  return sessionId.startsWith(UNNAMED_SESSION)
}

export function wasRoundJudged({ verdicts, gateResults, round }: StageRunState): boolean {
  return [...verdicts, ...gateResults].some((entry) => entry.round === round)
}

/** An earlier agent chose this test, so it must not decide what a new one makes. */
export function dropEarlierTest(
  { oneOff }: PipelineRunRecord,
  state: StageRunState,
  role: StageSessionRole
): void {
  if (oneOff && role !== 'check' && state.declaredTest) {
    state.declaredTest = null
    state.lockedTest = null
  }
}

/**
 * Saves a stage's start with its launch intent, in one write and before it is sent: from here on, the
 * session it replaces can't report a result.
 */
export function saveStart(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  intent: StageLaunchIntent,
  start: { steering: string[]; reportId: string | null; nowIso: string }
): BeforeStart {
  const state = run.stages[intent.stageId]!
  const { round, declaredTest, lockedTest } = state
  const { operationId, role } = intent.request
  state.startingHandoff = {
    id: attemptKey(run.runId, operationId),
    launch: operationId,
    role,
    relaunchOf: intent.relaunchOf,
    attempt: intent.attempts + 1,
    round: launchRound(intent),
    steering: start.steering,
    ...(start.reportId ? { reportKey: reportKey(start.reportId) } : {}),
    unanswered: true,
    asks: 1,
    askedAt: start.nowIso
  }
  state.round = launchRound(intent)
  dropEarlierTest(run, state, role)
  const expectedRevision = run.revision
  run.revision += 1
  run.updatedAt = start.nowIso
  runs.commitRun(run, expectedRevision, {
    begin: { operationId, kind: STAGE_LAUNCH, payload: intent }
  })
  return { round, declaredTest, lockedTest }
}

/** Counted before it is sent. The revision stays, so an agent handing over meanwhile isn't refused. */
export function countAsk(runs: PipelineRunStore, run: PipelineRunRecord, stageId: string): void {
  const start = run.stages[stageId]?.startingHandoff
  if (start) {
    start.asks += 1
    runs.commitRun(run, run.revision)
  }
}

/** The stage's start, while it waits on this launch. */
export function startOf(
  run: PipelineRunRecord | null,
  { stageId, request }: Pick<StageLaunchIntent, 'stageId' | 'request'>
): StartingHandoff | null {
  const start = run?.stages[stageId]?.startingHandoff
  return start?.launch === request.operationId ? start : null
}

/** Takes back what a refused start changed, unless work was judged or a test declared meanwhile. */
export function releaseRefusedStart(
  runs: PipelineRunStore,
  { projectKey, runId }: PipelineRunRecord,
  intent: StageLaunchIntent,
  before: BeforeStart,
  settle: EffectSettlement
): void {
  const run = runs.getRun(projectKey, runId)
  const start = startOf(run, intent)
  if (!run || !start) {
    runs.settleEffect(projectKey, settle)
    return
  }
  const state = run.stages[intent.stageId]!
  settleStart(start)
  if (state.round === start.round && !wasRoundJudged(state)) {
    state.round = before.round
  }
  if (before.declaredTest && !state.declaredTest) {
    state.declaredTest = before.declaredTest
    state.lockedTest = before.lockedTest
  }
  // The revision stays, because raising it would discard a check that is running.
  runs.commitRun(run, run.revision, { settle })
}

/** The start no longer waits on its launch, so saving the run lets go of what that asked for. */
export function settleStart(start: StartingHandoff): void {
  delete start.unanswered
  delete start.ended
}

/** Gives the next start another ID, so it can ask for other settings and text. */
export function abandonUnconfirmedStart(state: StageRunState): void {
  if (state.startingHandoff?.unanswered) {
    delete state.startingHandoff.unanswered
    state.abandonedStarts = (state.abandonedStarts ?? 0) + 1
  }
}

/** Notes who is at work when the agent of an unconfirmed start names it in a report. */
export function noteReport({ startingHandoff }: StageRunState, startId: string | undefined): void {
  if (startingHandoff?.unanswered && startingHandoff.id === startId) {
    startingHandoff.reported = true
  }
}

/** The session of an agent that reported, although no answer ever named it. */
export function sessionWithoutAnswer(
  stage: PipelineStage,
  { attempts }: StageRunState,
  start: StartingHandoff,
  { request }: StageLaunchIntent
) {
  return start.reported || start.awaitsReview || start.attempt <= attempts
    ? {
        sessionId: `${UNNAMED_SESSION}${start.id}`,
        surface: stage.interactive ? ('terminal' as const) : ('chat' as const),
        agent: request.agent,
        model: null,
        startedAt: start.askedAt
      }
    : null
}

export function unconfirmedStartBody(stage: PipelineStage, reason: string): string {
  return [
    `Quirky asked ${START_ASK_LIMIT} times and could not confirm that an agent started on ${stage.name}. The last answer: ${reason.slice(0, 300)}`,
    'One may be at work there. Try again starts another agent in its place, with the current settings.'
  ].join('\n')
}

export function unreadableStartBody(stage: PipelineStage): string {
  return [
    `Quirky could not read what it asked for when it started an agent on ${stage.name}, so it can't ask again.`,
    'One may be at work there. Try again starts another agent in its place, with the current settings.'
  ].join('\n')
}
