import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { Proposal, ProposalStatus } from './proposal-record'
import { isRetry } from './trial-retry'

type Links = Proposal['links']
type Waiting = { to: ProposalStatus; links: Links }

/** As before it was queued. The plan of a retry came with the retry and stays. */
export function unqueued(proposal: Proposal): Links {
  const { links } = proposal
  return { ...links, operationId: null, planDigests: isRetry(proposal) ? links.planDigests : [] }
}

/** Undoes the last event that asked for paid work. The authorization stays: nothing was spent. */
function beforeLastStart(proposal: Proposal): Waiting {
  const { links, history } = proposal
  const start = history.findLast(({ type }) =>
    ['launch', 'shortlist-frozen', 'confirm'].includes(type)
  )
  switch (start?.type) {
    case 'shortlist-frozen':
      return {
        to: 'searching',
        links: { ...links, searchId: null, shortlistDigest: null, shortlisted: [], planDigests: [] }
      }
    case 'confirm':
      return { to: 'evaluated', links: { ...links, planDigests: links.planDigests.slice(0, -1) } }
    default:
      return { to: 'authorized', links: unqueued(proposal) }
  }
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
