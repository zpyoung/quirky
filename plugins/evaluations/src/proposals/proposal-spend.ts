import type { Send } from '../records/evaluation-records'
import { spendProblem, type SpendUsage } from './authorized-spend'
import type { Proposal } from './proposal-record'
import { workNoteSchema, workRequestSchema } from './proposal-work-ports'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'

export type ProposalSpend = {
  authorizedMicros: number
  /** Measured. */
  chargedMicros: number
  /** Limits of work that still runs, or whose cost nobody knows. */
  heldMicros: number
  /** Some work ended without a known cost. */
  hasUnknownCost: boolean
}

export function authorizationIdOf({ history }: Proposal): string | null {
  return history.findLast(({ type }) => type === 'authorize')?.eventId ?? null
}

/** Null when nobody knows it, or not yet. */
function chargeOf({ status, reply }: Send): number | null {
  return status === 'closed' ? workNoteSchema.parse(reply).chargedMicros : null
}

/** All the work so far, whoever authorized it. A cost that isn't known counts at its limit. */
export function spentMicros(sends: readonly Send[]): number {
  return sends.reduce(
    (sum, send) => sum + (chargeOf(send) ?? workRequestSchema.parse(send.request).limitMicros),
    0
  )
}

/** All the work so far, also what an earlier authorization paid for. */
export function totalSpend(proposal: Proposal, sends: readonly Send[]): ProposalSpend {
  const spend: ProposalSpend = {
    authorizedMicros: proposal.authorization?.budgetMicros ?? 0,
    chargedMicros: 0,
    heldMicros: 0,
    hasUnknownCost: false
  }
  for (const send of sends) {
    const charged = chargeOf(send)
    if (charged === null) {
      spend.heldMicros += workRequestSchema.parse(send.request).limitMicros
      spend.hasUnknownCost ||= send.status === 'closed'
    } else {
      spend.chargedMicros += charged
    }
  }
  return spend
}

/** One authorization covers the search, the comparison and the holdout check together. */
export function authorizedSpend(proposal: Proposal, sends: readonly Send[]): ProposalSpend {
  const authorizationId = authorizationIdOf(proposal)
  return totalSpend(
    proposal,
    sends.filter(
      ({ request }) => workRequestSchema.parse(request).authorizationId === authorizationId
    )
  )
}

const remainingMicros = ({ authorizedMicros, chargedMicros, heldMicros }: ProposalSpend): number =>
  authorizedMicros - chargedMicros - heldMicros

/** What the lifecycle checks before new work: the limit of that work, and what is left for it. */
export function usageForWork(spend: ProposalSpend, limitMicros: number): SpendUsage {
  return {
    limitMicros,
    remainingMicros: remainingMicros(spend),
    remainingIsUpperBound: spend.hasUnknownCost
  }
}

/** New work starts only when all it may spend still fits. */
export function limitProblems(usage: SpendUsage): DecisionReason[] {
  const { limitMicros, remainingMicros: left } = usage
  return spendProblem(usage) === null && (limitMicros ?? 0) > (left ?? 0)
    ? [decisionReason('limit_above_remaining', `${limitMicros}/${left}`)]
    : []
}
