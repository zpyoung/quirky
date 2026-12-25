import type { AdaptiveLoopConfig, HardConstraint } from './adaptive-objective'
import { OBJECTIVE_METRIC_ID } from './adaptive-objective'
import type { ObjectiveExplanation } from './adaptive-observation'
import { assessComplete, assessImprove, type ObjectiveAssessment } from './adaptive-assessment'
import {
  BETWEEN_ITEMS_SCOPE,
  collectScopeEvidence,
  evidenceScopeOf,
  queueClaimKey,
  type ScopeEvidence
} from './adaptive-evidence-groups'
import { assessMaintain } from './adaptive-maintain-assessment'
import { heldByCritic } from './loop-critic-hold'
import {
  capPause,
  dispatchAction,
  holdWait,
  interruptionAction,
  pause,
  requestPause,
  resolveNextPrompt,
  timeCapPause,
  usageLimitAction,
  type AdaptiveDecisionContext,
  type DecideNextInput,
  type LoopAction
} from './loop-decision-rules'
import { hasFullStallWindow } from './loop-stall-window'

export type AdaptiveDecision = { action: LoopAction; explanation: ObjectiveExplanation }

const NOTHING_OBSERVED: AdaptiveDecisionContext = {
  objective: { revision: 1, since: {} },
  observations: [],
  currentInput: null,
  attemptsSince: 0,
  reviewedHitsThrough: 0
}

function assess(
  input: DecideNextInput,
  adaptive: AdaptiveLoopConfig,
  evidence: ScopeEvidence
): ObjectiveAssessment {
  const { objective } = adaptive
  const constraints = adaptive.constraints ?? []
  switch (objective.kind) {
    case 'complete':
      return assessComplete(objective, constraints, evidence)
    case 'improve':
      return assessImprove(objective, constraints, evidence)
    case 'maintain':
      return assessMaintain(objective, constraints, evidence, input.now)
  }
}

/** Hits a person has not resumed past still block, even if the process died before pausing. */
function unreviewedHits(input: DecideNextInput, reviewedThrough: number): LoopAction | null {
  const hit = input.history.findLast((record) => record.protectedPathHits.length > 0)
  return hit && hit.n > reviewedThrough
    ? pause('protected-path', hit.protectedPathHits.join(', '))
    : null
}

/** Caps, a stalled objective and usage limits, in the order a Standard loop checks them. */
function budgetAction(input: DecideNextInput, assessment: ObjectiveAssessment): LoopAction | null {
  const { loop, latest, now } = input
  const capped = capPause(input, latest)
  if (capped?.kind === 'pause') {
    // a turn that still runs can be measured once it ends, so nobody has to enter its usage yet
    const running = capped.detail === 'usage-unmeasured' ? holdWait(input.hold) : null
    if (running) {
      return running
    }
    return capped.detail === undefined ? pause(capped.reason, assessment.detail) : capped
  }
  if (!latest) {
    return null
  }
  return loop.noProgress &&
    assessment.stalled &&
    hasFullStallWindow(input.adaptive?.agents?.settledInWindow)
    ? pause('no-progress', assessment.detail)
    : usageLimitAction(loop, latest, now)
}

/** A worker that never settled was never diffed, so what it touched cannot be accepted yet. */
export function hasUncheckedAttempt({ loop, history }: DecideNextInput): boolean {
  const unsettled = history.slice(history.findLastIndex((row) => row.endReason === 'settled') + 1)
  return (loop.protectedPaths?.length ?? 0) > 0 && unsettled.some(({ unsent }) => !unsent)
}

/** Items finished before the queue's evidence was theirs, which nothing has proven. */
function unprovenItemCount(input: DecideNextInput, context: AdaptiveDecisionContext): number {
  const proven = new Set(context.observations.map(({ scope }) => scope))
  return (input.queue ?? []).filter((item) => !proven.has(queueClaimKey(item))).length
}

function workAction(input: DecideNextInput, assessment: ObjectiveAssessment): LoopAction {
  const spent = budgetAction(input, assessment)
  if (spent) {
    return spent
  }
  const next = resolveNextPrompt(input)
  return 'exhausted' in next
    ? pause('queue-exhausted', assessment.detail)
    : dispatchAction(input, next.promptSource)
}

function assessmentAction(
  input: DecideNextInput,
  assessment: ObjectiveAssessment,
  queueItemId: string | null
): LoopAction {
  const { next } = assessment
  switch (next.kind) {
    case 'observe':
      return (
        (next.reason === 'sample' ? timeCapPause(input) : holdWait(input.hold)) ?? {
          kind: 'observe',
          signals: next.signals,
          reason: next.reason,
          ...(next.compare ? { compare: next.compare } : {})
        }
      )
    case 'accept':
      return queueItemId === null ? { kind: 'complete' } : { kind: 'finish-item', queueItemId }
    case 'watch':
      // watching spends no iterations or money, so those caps wait until a repair is due
      return timeCapPause(input) ?? { kind: 'wait', until: next.until, reason: 'sampling' }
    case 'unmeasurable':
      return pause('measurement-unavailable', assessment.detail)
    case 'pause':
      return pause(next.reason, next.detail)
    case 'work':
      return workAction(input, assessment)
  }
}

/** Between items of an item-scoped queue: finish, or take the next one. */
function nextItemAction(
  input: DecideNextInput,
  adaptive: AdaptiveLoopConfig,
  constraints: readonly HardConstraint[],
  assessment: ObjectiveAssessment,
  unproven: number
): LoopAction {
  const next = resolveNextPrompt(input)
  if ('exhausted' in next) {
    return unproven > 0 ? pause('queue-exhausted', assessment.detail) : { kind: 'complete' }
  }
  const { promptSource } = next
  if (adaptive.objective.kind === 'complete' || promptSource === 'repeat') {
    return workAction(input, assessment)
  }
  return (
    budgetAction(input, assessment) ??
    holdWait(input.hold) ?? {
      kind: 'observe',
      signals: [OBJECTIVE_METRIC_ID, ...constraints.map(({ id }) => id)],
      reason: 'baseline',
      claim: promptSource
    }
  )
}

/** How an explanation names what the loop does next. */
export function outcomeOf(action: LoopAction): Pick<ObjectiveExplanation, 'outcome' | 'reason'> {
  switch (action.kind) {
    case 'observe':
      return { outcome: 'observing', reason: action.reason }
    case 'wait':
      return { outcome: 'waiting', reason: action.reason }
    case 'complete':
      return { outcome: 'succeeded', reason: 'accepted' }
    case 'finish-item':
      return { outcome: 'item-succeeded', reason: 'accepted' }
    case 'start-iteration':
      return { outcome: 'iterating', reason: 'objective-unmet' }
    case 'retry-crashed':
      return { outcome: 'iterating', reason: 'retry-crashed' }
    case 'pause': {
      const { reason } = action
      if (reason === 'user') {
        return { outcome: 'stopped', reason: action.detail ?? reason }
      }
      if (reason.startsWith('cap-')) {
        return { outcome: 'capped', reason }
      }
      return {
        outcome:
          reason === 'no-progress' || reason === 'queue-exhausted' ? 'best-effort' : 'paused',
        reason
      }
    }
  }
}

function explain(
  action: LoopAction,
  assessment: ObjectiveAssessment,
  context: AdaptiveDecisionContext,
  adaptive: AdaptiveLoopConfig,
  evidence: ScopeEvidence,
  scope: string | null
): ObjectiveExplanation {
  const { objective } = adaptive
  const requirements = objective.kind === 'complete' ? objective.requirements : undefined
  return {
    ...outcomeOf(action),
    detail: assessment.detail,
    objectiveRevision: context.objective.revision,
    ...(requirements ? { requirementRevision: requirements.revision } : {}),
    scope,
    progress: assessment.progress,
    unmet: assessment.unmet,
    baseline: assessment.baseline,
    current: assessment.current,
    best: assessment.best,
    ...(action.kind === 'wait' && action.reason === 'sampling' && typeof action.until === 'number'
      ? { nextObservationAt: action.until }
      : {}),
    evidence: evidence.current.observations.map(({ seq }) => seq)
  }
}

/**
 * Decides an adaptive loop from stored evidence. Pure, like `decideNext`, and it explains itself.
 * Holds, crashes, protected paths and the worker's questions come first; then the evidence is
 * completed before anything is judged, so a cap never hides whether its last iteration worked. A
 * worker's claim only asks for `on-claim` signals and is never evidence.
 */
export function decideAdaptive(
  input: DecideNextInput,
  adaptive: AdaptiveLoopConfig
): AdaptiveDecision {
  const context = input.adaptive ?? NOTHING_OBSERVED
  const queue = input.queue ?? []
  const scope = evidenceScopeOf(input.loop, queue)
  const betweenItems = scope === BETWEEN_ITEMS_SCOPE
  const itemInScope = queue.find((item) => queueClaimKey(item) === scope)
  const evidence = collectScopeEvidence(context, input.history, scope)
  const assessed = assess(input, adaptive, evidence)
  const emptied = betweenItems && 'exhausted' in resolveNextPrompt(input)
  const unproven = emptied ? unprovenItemCount(input, context) : 0
  const assessment = ((): ObjectiveAssessment => {
    if (emptied) {
      const detail =
        unproven > 0
          ? `queue items finished without evidence: ${unproven}`
          : 'no queue items remain'
      return { ...assessed, detail, unmet: [] }
    }
    const checked: ObjectiveAssessment =
      assessed.next.kind === 'accept' && hasUncheckedAttempt(input)
        ? {
            ...assessed,
            next: { kind: 'work' },
            detail: `${assessed.detail}; the unfinished attempt is unchecked for protected paths`
          }
        : assessed
    return heldByCritic(checked, context.agents?.critic ?? null)
  })()
  const action =
    interruptionAction(input) ??
    unreviewedHits(input, context.reviewedHitsThrough) ??
    (input.latest ? requestPause(input.latest) : null) ??
    (betweenItems
      ? nextItemAction(input, adaptive, adaptive.constraints ?? [], assessment, unproven)
      : assessmentAction(input, assessment, itemInScope?.id ?? null))
  const explained = betweenItems ? null : scope
  return {
    action,
    explanation: explain(action, assessment, context, adaptive, evidence, explained)
  }
}
