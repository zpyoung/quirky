import { z } from 'zod'
import { tokenSchema } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { proposalStatusSchema, type Proposal } from './proposal-record'
import { authorizedSpend, type ProposalSpend } from './proposal-spend'
import {
  loadProposal,
  proposalCatalog,
  proposalDigest,
  proposalEvent,
  proposalKey
} from './proposal-store'
import { workNoteSchema, workRequestSchema } from './proposal-work-ports'
import { catalogEntries, pageOf, pageQuerySchema, type Page } from './record-catalog'

/**
 * For the panel only. These answers hold validation and holdout results, so no tool may return
 * them: agents read `proposal-agent-views`.
 */
export const proposalListQuerySchema = pageQuerySchema.extend({
  statuses: z.array(proposalStatusSchema).min(1).nullable().default(null),
  patternId: tokenSchema.nullable().default(null)
})

type SourceView = Omit<Proposal['sources'][number], 'runBases'>

/** One entry per source, never one total: two sources can count the same tasks. */
type Denominators = Pick<
  Proposal['sources'][number],
  'sourceId' | 'origin' | 'state' | 'tasks' | 'outcomes' | 'coverage'
>[]

export type ProposalSummary = Pick<
  Proposal,
  'id' | 'title' | 'status' | 'proposer' | 'cohort' | 'pattern' | 'spendLimitMicros' | 'createdAt'
> & {
  revision: number
  updatedAt: number
  changeKind: Proposal['change']['kind']
  denominators: Denominators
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

function denominatorsOf({ sources }: Proposal): Denominators {
  return sources.map(({ sourceId, origin, state, tasks, outcomes, coverage }) => ({
    sourceId,
    origin,
    state,
    tasks,
    outcomes,
    coverage
  }))
}

export function listProposals(
  records: EvaluationRecords,
  projectKey: string,
  query: z.input<typeof proposalListQuerySchema>
): Page<ProposalSummary> {
  const { statuses, patternId, ...page } = proposalListQuerySchema.parse(query)
  const entries = catalogEntries(records, projectKey, proposalCatalog)
  const { items, ...rest } = pageOf(
    entries,
    page,
    (entry) =>
      (statuses === null || statuses.includes(entry.status)) &&
      (patternId === null || patternId === entry.patternId)
  )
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
        changeKind: change.kind,
        denominators: denominatorsOf(proposal)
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
    spend: authorizedSpend(proposal, sends),
    work: sends.map(({ operationId, status, reference, request, reply, createdAt }) => {
      const { kind, planDigest, limitMicros } = workRequestSchema.parse(request)
      const result = status === 'closed' ? workNoteSchema.parse(reply) : null
      return { operationId, kind, status, reference, planDigest, limitMicros, result, createdAt }
    })
  }
}

/** One history entry with every fact it was decided on. Null when either is unknown. */
export function proposalHistoryEvent(
  records: EvaluationRecords,
  key: StateKey,
  eventId: string
): unknown {
  const entry = loadProposal(records, key)?.proposal.history.find(
    (candidate) => candidate.eventId === eventId
  )
  return entry === undefined ? null : proposalEvent(records, key.projectKey, entry)
}
