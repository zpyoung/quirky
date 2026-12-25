import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import type { Snapshot } from '../fork-heimdall/snapshot'
import {
  activeObjectiveRevision,
  latestObjectiveAttempt,
  objectiveNoAction,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import { decidePlannerAction } from './decide-planner'
import { owedRequirementIds, unacceptedRequirementIds } from './decide-requirements'
import type {
  ObjectivePendingReport,
  ObjectiveRevisionProjection,
  ObjectiveWorld
} from './detail-types'
import { objectiveReviewBlockedDeviation } from './deviation-context'
import { objectiveRepairEpisodeAttempts } from './objective-repair-state'
import {
  requirementRepairNeedsDecision,
  requirementRepairSummary,
  type RequirementRepairDecision
} from './requirement-repair-history'
import type { RequirementVerificationEntry } from './requirement-verification'

const GAP_REASON_MAX_LENGTH = 400
const OWNER_OPTIONS =
  'Options: dispatch-planner with guidance for one more correction, amend-plan, or ask-human to change the approved requirements. Nothing is delivered until every required requirement is verified.'

/**
 * Required behaviour a current independent review found partial or missing. An unverified or outdated
 * answer is never one: it is checked again, not repaired.
 */
export function confirmedRequirementGaps(world: ObjectiveWorld): RequirementVerificationEntry[] {
  const state = world.requirements
  const revision = activeObjectiveRevision(world)
  if (state?.mode !== 'enforced' || state.status !== 'approved' || !revision) {
    return []
  }
  const owedIds = owedRequirementIds(world, 'revision', revision.id)
  return (state.verification?.requirements ?? []).filter(
    ({ id, required, verdict, findingId }) =>
      required &&
      (verdict === 'partial' || verdict === 'missing') &&
      findingId !== null &&
      !owedIds.includes(id)
  )
}

function bounded(text: string): string {
  return text.length > GAP_REASON_MAX_LENGTH ? `${text.slice(0, GAP_REASON_MAX_LENGTH - 1)}…` : text
}

function repairDecision(
  world: ObjectiveWorld,
  gaps: readonly RequirementVerificationEntry[]
): RequirementRepairDecision {
  const applied = gaps.flatMap(({ repairs }) => repairs?.applied ?? [])
  const attemptedTaskKeys = [...new Set(applied.flatMap(({ taskKeys }) => taskKeys))]
  const refused = (world.plan.patches ?? [])
    .filter(({ status, rejection }) => status === 'rejected' && rejection !== null)
    .sort((left, right) => right.createdAtMs - left.createdAtMs)[0]
  return {
    unmetRequirementIds: gaps.map(({ id }) => id),
    attemptedTaskKeys,
    summary: requirementRepairSummary([
      `Already applied: ${attemptedTaskKeys.join(', ') || 'no correction'}.`,
      ...(refused?.rejection ? [`Last refused repair: ${bounded(refused.rejection)}`] : []),
      ...gaps.map(({ id, verdict, reason }) => `${id} is ${verdict}: ${bounded(reason ?? '')}`)
    ])
  }
}

/** Tells whoever is asked about another repair what was found and what was already tried. */
export function describeRequirementRepairDecision(
  world: ObjectiveWorld,
  outcome: ObjectiveDecisionOutcome
): ObjectiveDecisionOutcome {
  const { action } = outcome
  if (
    action?.kind !== 'dispatch-planner' ||
    action.plannerMode !== 'repair' ||
    action.approvalRequired !== true
  ) {
    return outcome
  }
  const gaps = confirmedRequirementGaps(world)
  return gaps.length === 0
    ? outcome
    : { ...outcome, action: { ...action, ...repairDecision(world, gaps) } }
}

/**
 * Whether the later stages should say if a refused repair is still needed. The planning stage retries
 * one until it applies, but once every task is done the gap may have been closed another way.
 */
export function refusedRepairNeedsReason(
  world: ObjectiveWorld,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  { action }: ObjectiveDecisionOutcome
): boolean {
  const revision = activeObjectiveRevision(world)
  return (
    world.requirements?.mode === 'enforced' &&
    revision !== null &&
    action?.kind === 'dispatch-planner' &&
    action.plannerMode === 'repair' &&
    world.plan.nodes.every(
      ({ revisionId, state }) => revisionId !== revision.id || state === 'succeeded'
    ) &&
    unacceptedRequirementIds(world, ledger, attempts, revision.id).length === 0
  )
}

/** A stage that wants a repair continues the refused one; any other step replaces it. */
export function continueRefusedRepair(
  refused: ObjectiveDecisionOutcome | null,
  outcome: ObjectiveDecisionOutcome | null
): ObjectiveDecisionOutcome | null {
  return refused &&
    outcome &&
    ('deviation' in outcome || outcome.action?.kind === 'dispatch-planner')
    ? refused
    : outcome
}

/** Keeps the planner's view of why its last repair for these gaps was refused. */
function repairReason(
  world: ObjectiveWorld,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  revisionId: string
): 'replan-after-failure' | 'replan-after-block' {
  const { sinceOrdinal } = objectiveRepairEpisodeAttempts(world, ledger, attempts, revisionId)
  const refused = (world.plan.patches ?? []).some(
    (patch) =>
      patch.revisionId === revisionId &&
      patch.repairOrdinal > sinceOrdinal &&
      patch.status === 'rejected' &&
      patch.rejection !== 'plan-review-revise'
  )
  return refused ? 'replan-after-failure' : 'replan-after-block'
}

/**
 * Sends confirmed gaps to the ordinary repair planner. Each requirement gets one correction without
 * asking; a gap that outlives it is one decision for whoever answers for this run.
 */
export function decideRequirementRepair(
  snapshot: Snapshot<ObjectiveWorld>,
  ledger: WatcherLedger,
  attempts: readonly ObjectiveAttempt[],
  reports: readonly ObjectivePendingReport[],
  revision: ObjectiveRevisionProjection,
  ownerConfigured: boolean
): ObjectiveDecisionOutcome | null {
  const { world } = snapshot
  const gaps = confirmedRequirementGaps(world)
  if (gaps.length === 0) {
    return null
  }
  if (world.capabilities?.plan === 'off') {
    return objectiveNoAction('review', 'requirements-unmet', gaps.map(({ id }) => id).join(', '))
  }
  const planning = decidePlannerAction(
    snapshot,
    ledger,
    attempts,
    reports,
    repairReason(world, ledger, attempts, revision.id),
    revision.number
  )
  const { action } = planning
  if (action?.kind !== 'dispatch-planner') {
    return planning
  }
  const automatic = gaps.some(({ repairs }) => !requirementRepairNeedsDecision(repairs))
  if (automatic && action.approvalRequired !== true) {
    return planning
  }
  const review = latestObjectiveAttempt(
    attempts,
    (candidate) => candidate.kind === 'dispatch-reviewer' && candidate.revisionId === revision.id
  )
  const dispatchId = review?.attempt.dispatchId
  if (ownerConfigured && dispatchId !== undefined) {
    const { unmetRequirementIds, summary } = repairDecision(world, gaps)
    return {
      action: null,
      deviation: objectiveReviewBlockedDeviation({
        role: 'reviewer',
        dispatchId,
        summary: `Still not met: ${unmetRequirementIds.join(', ')}`,
        detail: `${OWNER_OPTIONS}\n${summary}`
      })
    }
  }
  return describeRequirementRepairDecision(world, {
    ...planning,
    action: { ...action, approvalRequired: true }
  })
}
