import { mayHaveRun, type Proposal } from './proposal-record'

export type ProposerFeedback = {
  proposalId: string
  /** `launched` for good, whatever came of it. */
  progress: 'open' | 'launched' | 'closed'
  /** Only for a proposal that was closed before anyone ran it. */
  dismissalReason: string | null
  /** Only until the launch: evidence is judged for as long as a proposal stays open. */
  sources: { sourceId: string; state: Proposal['sources'][number]['state'] }[]
  developmentResults: { candidateDigest: string; outcome: string }[]
}

/**
 * All a proposer may learn. Validation and holdout results are left out, and so is that they exist:
 * an offer, a dismissal or a new trial after a launch would tell.
 */
export function proposerFeedback(proposal: Proposal): ProposerFeedback {
  const { id, status, sources, links, earlierTrials, dismissal } = proposal
  const isLaunched = mayHaveRun(proposal)
  const isClosed = ['dismissed', 'stale'].includes(status)
  return {
    proposalId: id,
    progress: isLaunched ? 'launched' : isClosed ? 'closed' : 'open',
    dismissalReason: isLaunched ? null : (dismissal?.reason ?? null),
    sources: isLaunched ? [] : sources.map(({ sourceId, state }) => ({ sourceId, state })),
    developmentResults: [...earlierTrials.flatMap(({ verdicts }) => verdicts), ...links.verdicts]
      .filter(({ partition }) => partition === 'development')
      .map(({ candidateDigest, outcome }) => ({ candidateDigest, outcome }))
  }
}
