import { z } from 'zod'
import {
  isTrajectoryUnknown,
  readTrajectoryEvent,
  TRAJECTORY_REFERENCE_LIMIT,
  type Known
} from '../../packages/plugin-sdk/trajectory'
import { structuralValuesEqual } from '../structural-value-equality'
import { isContextReset, SHADOW_ACTIONS, type ShadowAction } from './shadow-actions'
import { isIndependent } from './shadow-prefix-facts'
import type { ShadowProposal, ShadowResult } from './shadow-ranking'
import type { ShadowDelivery, ShadowRefusal } from './shadow-snapshot'

const SHADOW_OUTCOME_VERSION = 1

const TakenActionSchema = z.strictObject({
  position: z.number().int().nonnegative(),
  /** `other` for something this policy can't propose. */
  action: z.enum([...SHADOW_ACTIONS, 'other']),
  by: z.enum(['user', 'agent', 'host']),
  events: z
    .array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/))
    .max(TRAJECTORY_REFERENCE_LIMIT)
})
type ShadowTakenAction = z.infer<typeof TakenActionSchema>

type ShadowObservation = {
  position: number
  event: string
  check: string
  status: 'passed' | 'failed'
}

/** What happened after a proposal. It never flows back into a snapshot of the same point. */
export type ShadowOutcome = {
  version: typeof SHADOW_OUTCOME_VERSION
  proposal: string
  taken: Known<ShadowTakenAction>
  /**
   * The first check the host observed after the action, whether or not the action caused it. While
   * the action is unknown, the first one after the as-of point.
   */
  next: Known<ShadowObservation>
}

type ShadowOutcomeRead =
  | { status: 'recorded'; outcome: ShadowOutcome }
  | { status: 'refused'; reason: 'malformed_action' | 'before_as_of' }

function nextObservation(
  { asOf, subject }: ShadowProposal,
  later: readonly ShadowDelivery[],
  after: number
): Known<ShadowObservation> {
  let next: ShadowObservation | null = null
  for (const { position, event: value } of later) {
    const read = readTrajectoryEvent(value)
    if (read.status !== 'read' || position <= after || (next && position >= next.position)) {
      continue
    }
    const { event } = read
    const isOfRun =
      event.scope.project === subject.project &&
      event.scope.host === subject.host &&
      event.scope.run === subject.run
    // An old result can be delivered again.
    const isNew =
      !isTrajectoryUnknown(event.observedAt) && Date.parse(event.observedAt) > Date.parse(asOf.at)
    if (
      isOfRun &&
      isNew &&
      isIndependent(event) &&
      event.type === 'check' &&
      (event.status === 'passed' || event.status === 'failed')
    ) {
      next = { position, event: event.id, check: event.check, status: event.status }
    }
  }
  return next ?? { unknown: 'not_observed' }
}

/** `later` is what the recorder held after the as-of point, in the same log. */
export function recordShadowOutcome(
  proposal: ShadowProposal,
  { taken, later }: { taken: unknown; later: readonly ShadowDelivery[] }
): ShadowOutcomeRead {
  const parsed = TakenActionSchema.safeParse(taken)
  if (!parsed.success && !isTrajectoryUnknown(taken)) {
    return { status: 'refused', reason: 'malformed_action' }
  }
  const { position } = proposal.asOf
  if (parsed.success && parsed.data.position <= position) {
    return { status: 'refused', reason: 'before_as_of' }
  }
  return {
    status: 'recorded',
    outcome: {
      version: SHADOW_OUTCOME_VERSION,
      proposal: proposal.id,
      taken: parsed.success ? parsed.data : { unknown: 'not_reported' },
      next: nextObservation(proposal, later, parsed.success ? parsed.data.position : position)
    }
  }
}

type ShadowComparison = {
  policies: string[]
  /** Distinct proposals. A replayed one counts once. */
  proposals: number
  refused: Partial<Record<ShadowRefusal, number>>
  coverage: Record<ShadowProposal['coverage']['status'], number> & {
    abstained: number
    actionKnown: number
    observedNext: number
    /** Outcomes whose proposal wasn't given. */
    unmatched: number
  }
  /** Only proposals that didn't abstain and whose real action is known. */
  disagreement: {
    compared: number
    agreed: number
    pairs: { proposed: ShadowAction; taken: ShadowTakenAction['action']; proposals: string[] }[]
  }
  /** Cases to inspect. Neither shows that the reset was wrong. */
  potentiallyUnnecessaryResets: {
    /** The engine or agent reset while the policy would have continued or waited. */
    taken: { resets: number; proposals: string[] }
    /** The policy would have reset, but work went on and the next check passed. */
    proposed: { resets: number; proposals: string[] }
  }
}

const isConflict = (value: Known<unknown>) =>
  isTrajectoryUnknown(value) && value.unknown === 'conflicting_records'

/** The same in any order: a contradiction stays one, and a known value beats an unknown one. */
function agreedValue<T>(left: Known<T>, right: Known<T>): Known<T> {
  if (isConflict(left) || isTrajectoryUnknown(right)) {
    return isConflict(right) ? right : left
  }
  if (isConflict(right) || isTrajectoryUnknown(left)) {
    return right
  }
  return structuralValuesEqual(left, right) ? left : { unknown: 'conflicting_records' }
}

function agreedOutcome(left: ShadowOutcome, right: ShadowOutcome): ShadowOutcome {
  const [isLeftOpen, isRightOpen] = [left, right].map(
    ({ taken }) => isTrajectoryUnknown(taken) && !isConflict(taken)
  )
  // Without an action, `next` can be a check from before it.
  if (isLeftOpen !== isRightOpen) {
    return isLeftOpen ? right : left
  }
  return {
    ...left,
    taken: agreedValue(left.taken, right.taken),
    next: agreedValue(left.next, right.next)
  }
}

function keepsWorking(action: ShadowTakenAction['action']): boolean {
  return action === 'continue' || action === 'wait'
}

/** Joins proposals with what really happened. Counts only: it doesn't say which was right. */
export function compareShadowOutcomes(
  results: readonly ShadowResult[],
  outcomes: readonly ShadowOutcome[]
): ShadowComparison {
  const proposals = new Map<string, ShadowProposal>()
  const refused: ShadowComparison['refused'] = {}
  for (const result of results) {
    if (result.status === 'proposed') {
      proposals.set(result.proposal.id, result.proposal)
    } else {
      refused[result.reason] = (refused[result.reason] ?? 0) + 1
    }
  }
  const known = new Map<string, ShadowOutcome>()
  for (const outcome of outcomes) {
    const held = known.get(outcome.proposal)
    known.set(outcome.proposal, held ? agreedOutcome(held, outcome) : outcome)
  }
  const comparison: ShadowComparison = {
    policies: [...new Set([...proposals.values()].map(({ policy }) => policy))].sort(),
    proposals: proposals.size,
    refused,
    coverage: {
      complete: 0,
      partial: 0,
      unknown: 0,
      abstained: 0,
      actionKnown: 0,
      observedNext: 0,
      unmatched: [...known.keys()].filter((id) => !proposals.has(id)).length
    },
    disagreement: { compared: 0, agreed: 0, pairs: [] },
    potentiallyUnnecessaryResets: {
      taken: { resets: 0, proposals: [] },
      proposed: { resets: 0, proposals: [] }
    }
  }
  const { coverage, disagreement, potentiallyUnnecessaryResets: resets } = comparison
  for (const id of [...proposals.keys()].sort()) {
    const proposal = proposals.get(id)
    if (!proposal) {
      continue
    }
    const { proposed } = proposal
    const outcome = known.get(id)
    coverage[proposal.coverage.status] += 1
    coverage.abstained += Number(proposed === 'abstain')
    resets.proposed.resets += Number(isContextReset(proposed))
    const next = outcome && !isTrajectoryUnknown(outcome.next) ? outcome.next : null
    coverage.observedNext += Number(next !== null)
    if (!outcome || isTrajectoryUnknown(outcome.taken)) {
      continue
    }
    const { action, by } = outcome.taken
    coverage.actionKnown += 1
    // A reset the user asked for isn't the engine's to justify.
    if (isContextReset(action) && by !== 'user') {
      resets.taken.resets += 1
      if (keepsWorking(proposed)) {
        resets.taken.proposals.push(id)
      }
    }
    if (isContextReset(proposed) && keepsWorking(action) && next?.status === 'passed') {
      resets.proposed.proposals.push(id)
    }
    if (proposed === 'abstain') {
      continue
    }
    disagreement.compared += 1
    if (action === proposed) {
      disagreement.agreed += 1
      continue
    }
    const pair = disagreement.pairs.find(
      (entry) => entry.proposed === proposed && entry.taken === action
    )
    if (pair) {
      pair.proposals.push(id)
    } else {
      disagreement.pairs.push({ proposed, taken: action, proposals: [id] })
    }
  }
  return comparison
}
