import type { HandoffChoice } from '@quirky/plugin-sdk/handoff'
import {
  consultReferee,
  decideReferee,
  REFEREE_DEFAULT_POLICY,
  settleRefereeOutcome,
  type RefereeAction,
  type RefereeHold,
  type RefereeProvider,
  type RefereeRecord
} from '@quirky/plugin-sdk/referee'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageHandoff, type StageSide } from '../domain/stage-sides'
import type { PipelineRunRecord, StageRunState } from './run-state'
import type { PipelineRunStore } from './run-store'
import { stageAttemptCap } from './stage-attempt-cap'
import { stageAllowance, stageProgressInput } from './stage-progress-input'

const PROVIDER_BOUNDS = { timeMs: 20_000, costUsd: 0.25 }
const RECORDS_KEPT = 64

/** What this stage can really do. The rest is reported as unsupported, never approximated. */
function supportedActions(run: PipelineRunRecord, stage: PipelineStage): RefereeAction[] {
  const author = stage.rounds?.mode === 'check-then-fix' ? 'fix' : 'work'
  const resets = run.oneOff !== null && stageHandoff(stage, author)?.policy === 'adaptive'
  return ['continue', 'escalate', ...(resets ? (['reset'] as const) : [])]
}

function holdsOn(
  fresh: PipelineRunRecord,
  stage: PipelineStage,
  consultedAt: number
): RefereeHold[] {
  const state = fresh.stages[stage.id]
  return [
    ...(fresh.status === 'running' ? [] : (['stop_requested'] as const)),
    ...(fresh.revision === consultedAt ? [] : (['decision_overtaken'] as const)),
    ...(state?.decisions.some((decision) => decision.state === 'pending')
      ? (['user_decision'] as const)
      : []),
    ...(state && state.attempts < stageAttemptCap(stage, state) ? [] : (['hard_cap'] as const))
  ]
}

/**
 * Asks, once a failed check is saved, whether the stage's approach still pays off. The answer is
 * saved with the run before anything is done about it. Null when the stage didn't opt in.
 */
export async function consultStageReferee(
  { runs, provider, nowMs }: { runs: PipelineRunStore; provider?: RefereeProvider; nowMs: number },
  run: PipelineRunRecord,
  stage: PipelineStage
): Promise<RefereeRecord | null> {
  const config = stage.referee
  const state = run.stages[stage.id]
  if (!config || !state) {
    return null
  }
  const cost = runs.history.getRunDetail(run.projectKey, run.runId)?.run.cost
  const allowance = stageAllowance(stage, state, cost, nowMs)
  const input = stageProgressInput(run, stage, state, allowance, nowMs)
  const consultedAt = run.revision
  const consultation = await consultReferee({
    input,
    provider,
    bounds: PROVIDER_BOUNDS,
    now: () => Math.max(nowMs, Date.now())
  })
  const fresh = runs.getRun(run.projectKey, run.runId)
  const current = fresh?.stages[stage.id]
  if (!fresh || !current) {
    return null
  }
  const record = decideReferee({
    consultation,
    input,
    policy: {
      mode: config.mode,
      minConfidence: config.minConfidence ?? REFEREE_DEFAULT_POLICY.minConfidence,
      cooldown: config.cooldown ?? REFEREE_DEFAULT_POLICY.cooldown
    },
    host: {
      now: nowMs + consultation.cost.ms,
      owned: fresh.lease !== null && fresh.scopeEpoch === run.scopeEpoch,
      supported: supportedActions(fresh, stage),
      holds: holdsOn(fresh, stage, consultedAt)
    }
  })
  const savedAt = fresh.revision
  current.referee = [
    ...(current.referee ?? []).map((entry) => settleRefereeOutcome(entry, input)),
    record
  ].slice(-RECORDS_KEPT)
  // Raising the revision would discard whatever started meanwhile, such as the next check.
  fresh.revision += savedAt === consultedAt ? 1 : 0
  runs.commitRun(fresh, savedAt)
  return record
}

/**
 * For a card that was refused: the record must not say the owner was asked, and the stage goes on by
 * its limits. A request that is still saved will be sent again, so its record stands.
 */
export function withdrawEscalation(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  stage: PipelineStage
): void {
  const fresh = runs.getRun(run.projectKey, run.runId)
  const state = fresh?.stages[stage.id]
  const latest = state?.referee?.at(-1)
  if (fresh && !state?.filing && latest?.effective?.action === 'escalate') {
    latest.effective = null
    latest.veto = { reason: 'resource_unavailable', subject: null }
    runs.commitRun(fresh, fresh.revision)
  }
}

/**
 * The advice an adaptive handoff may follow for the session about to start: what was decided about
 * the last failed attempt, and only for the first session since then.
 */
export function stageRefereeAdvice({
  stage,
  state,
  side
}: {
  stage: PipelineStage
  state: StageRunState
  side: StageSide
}): HandoffChoice | null {
  const latest = state.referee?.at(-1)
  if (
    !latest?.effective ||
    !latest.recommendation ||
    !stage.referee ||
    side === 'check' ||
    latest.basis.attempt !== String(state.attempts) ||
    state.sessions.some(({ role, attempt }) => role !== 'check' && attempt > state.attempts)
  ) {
    return null
  }
  const { reason } = latest.recommendation
  switch (latest.effective.action) {
    case 'reset':
      return { policy: 'evidence-only', reason }
    case 'continue':
      return { policy: 'continue', reason }
    default:
      return null
  }
}

/** Card text for a stage the referee says needs its owner. */
export function stalledStageBody(stage: PipelineStage, { recommendation }: RefereeRecord): string {
  const { reason = '', evidence = [] } = recommendation ?? {}
  return [
    `${stage.name} is no longer getting anywhere (${reason.replaceAll('_', ' ')}; attempts ${evidence.join(', ')}).`,
    'Its attempts and other limits stay as they are if you let it go on.'
  ].join('\n')
}

/** The advice of a stage for its run's own page, oldest first. */
export function stageAdviceSummary(run: PipelineRunRecord | null, stageId: string) {
  return (run?.stages[stageId]?.referee ?? []).map(
    ({ basis, mode, source, recommendation, veto, cost, outcome }) => ({
      attempt: basis.attempt,
      mode,
      source,
      action: recommendation?.action ?? null,
      reason: recommendation?.reason ?? null,
      evidence: recommendation?.evidence ?? [],
      veto: veto?.reason ?? null,
      costUsd: cost.usd,
      outcome: outcome?.progress ?? null
    })
  )
}
