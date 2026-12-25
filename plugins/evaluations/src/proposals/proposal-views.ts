import type { z } from 'zod'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { Proposal } from './proposal-record'
import { totalSpend, type ProposalSpend } from './proposal-spend'
import { loadProposal, proposalCatalog, proposalDigest, proposalKey } from './proposal-store'
import { workNoteSchema, workRequestSchema } from './proposal-work-ports'
import { catalogEntries, pageOf, pageQuerySchema, type Page } from './record-catalog'

/**
 * For the panel only. These answers hold validation and holdout results, so no tool may return
 * them: agents read `proposal-agent-views`.
 */
type SourceView = Omit<Proposal['sources'][number], 'runBases'>

export type ProposalSummary = Pick<
  Proposal,
  'id' | 'title' | 'status' | 'proposer' | 'cohort' | 'pattern' | 'spendLimitMicros' | 'createdAt'
> & {
  revision: number
  updatedAt: number
  changeKind: Proposal['change']['kind']
}

export type ProposalDetail = {
  revision: number
  /** Send it back with a person's decision. */
  digest: string
  proposal: Omit<Proposal, 'sources'> & { sources: SourceView[] }
  spend: ProposalSpend
  work: {
    operationId: string
    kind: 'search' | 'experiment'
    /** `unknown` means that nobody can tell yet whether it started. */
    status: 'unknown' | 'running' | 'stopping' | 'closed'
    reference: string | null
    planDigest: string | null
    limitMicros: number
    result: z.infer<typeof workNoteSchema> | null
    createdAt: number
  }[]
}

export function listProposals(
  records: EvaluationRecords,
  projectKey: string,
  query: z.input<typeof pageQuerySchema>
): Page<ProposalSummary> {
  const entries = catalogEntries(records, projectKey, proposalCatalog)
  const { items, ...rest } = pageOf(entries, pageQuerySchema.parse(query))
  return {
    ...rest,
    items: items.flatMap(({ id }) => {
      const stored = loadProposal(records, proposalKey(projectKey, id))
      if (stored === null) {
        return []
      }
      const { proposal, revision, updatedAt } = stored
      const { title, status, proposer, cohort, pattern, spendLimitMicros, createdAt, change } =
        proposal
      return {
        id,
        title,
        status,
        proposer,
        cohort,
        pattern,
        spendLimitMicros,
        createdAt,
        revision,
        updatedAt,
        changeKind: change.kind
      }
    })
  }
}

export function proposalDetail(records: EvaluationRecords, key: StateKey): ProposalDetail | null {
  const stored = loadProposal(records, key)
  if (stored === null) {
    return null
  }
  const { proposal, revision } = stored
  const sends = records.sends(key)
  return {
    revision,
    digest: proposalDigest(proposal),
    proposal: {
      ...proposal,
      sources: proposal.sources.map(({ runBases: _pinned, ...source }) => source)
    },
    spend: totalSpend(proposal, sends),
    work: sends.map(({ operationId, status, reference, request, reply, createdAt }) => {
      const { kind, planDigest, limitMicros } = workRequestSchema.parse(request)
      const result = status === 'closed' ? workNoteSchema.parse(reply) : null
      return { operationId, kind, status, reference, planDigest, limitMicros, result, createdAt }
    })
  }
}
