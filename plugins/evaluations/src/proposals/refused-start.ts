import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Proposal, ProposalStatus } from './proposal-record'

type Links = Proposal['links']
type Waiting = { to: ProposalStatus; links: Links }

/** As before it was queued. */
export const unqueued = ({ links }: Proposal): Links => ({
  ...links,
  operationId: null,
  planDigests: []
})

/** Undoes the last event that asked for paid work. The authorization stays: nothing was spent. */
function beforeLastStart(proposal: Proposal): Waiting {
  const { links, history } = proposal
  const start = history.findLast(({ type }) => type === 'launch' || type === 'shortlist-frozen')
  return start?.type === 'shortlist-frozen'
    ? {
        to: 'searching',
        links: { ...links, searchId: null, shortlistDigest: null, shortlisted: [], planDigests: [] }
      }
    : { to: 'authorized', links: unqueued(proposal) }
}

/** `planDigest` is the plan that was refused, or null for a search. */
export function returnToWaiting(
  proposal: Proposal,
  planDigest: string | null
): { to: ProposalStatus; reasons: DecisionReason[]; changes: { links: Links } } {
  const { links } = proposal
  const active = links.planDigests.at(-1) ?? null
  const { to, links: before } = beforeLastStart(proposal)
  return {
    to,
    reasons: [
      ...(planDigest === active ? [] : [decisionReason('plan_mismatch', planDigest)]),
      ...(links.verdicts.some((verdict) => verdict.planDigest === active)
        ? [decisionReason('verdict_recorded', active)]
        : [])
    ],
    changes: { links: before }
  }
}
