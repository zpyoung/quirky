import type { Proposal, ProposalStatus } from './proposal-record'

export type ProposerFeedback = {
  proposalId: string
  progress: 'open' | 'running' | 'closed'
  /** Only for a proposal that was closed before anyone ran it. */
  dismissalReason: string | null
  sources: { sourceId: string; state: Proposal['sources'][number]['state'] }[]
  developmentResults: { candidateDigest: string; outcome: string }[]
}

const PROGRESS: Record<ProposalStatus, ProposerFeedback['progress']> = {
  draft: 'open',
  'in-review': 'open',
  authorized: 'open',
  queued: 'open',
  searching: 'running',
  testing: 'running',
  // A proposer who could tell these apart would learn a sealed result.
  evaluated: 'running',
  offered: 'closed',
  dismissed: 'closed',
  stale: 'closed'
}

/** All a proposer may learn. Validation and holdout results are left out, and so is that they exist. */
export function proposerFeedback(proposal: Proposal): ProposerFeedback {
  const { id, status, sources, links, earlierTrials, dismissal, history } = proposal
  const wasRun = history.some(({ type }) => type === 'launch')
  return {
    proposalId: id,
    // going back to review after a trial, and only then turning stale, would tell that it ended undecided
    progress:
      wasRun && (status === 'stale' || PROGRESS[status] === 'open') ? 'running' : PROGRESS[status],
    dismissalReason: wasRun ? null : (dismissal?.reason ?? null),
    sources: sources.map(({ sourceId, state }) => ({ sourceId, state })),
    developmentResults: [...earlierTrials.flatMap(({ verdicts }) => verdicts), ...links.verdicts]
      .filter(({ partition }) => partition === 'development')
      .map(({ candidateDigest, outcome }) => ({ candidateDigest, outcome }))
  }
}
