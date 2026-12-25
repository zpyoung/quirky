import { z } from 'zod'
import { tokenSchema } from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import {
  ANALYSIS_KIND,
  analysisCatalog,
  analysisStateSchema,
  patternReportSchema,
  readFinding,
  REPORT_DOCUMENT,
  type Finding
} from './analysis-record'
import type { PatternSupport } from './pattern-support'
import { loadProposal, proposalCatalog, proposalKey } from './proposal-store'
import { proposerFeedback, type ProposerFeedback } from './proposer-feedback'
import { catalogEntries, pageOf, pageQuerySchema, type Page } from './record-catalog'

/**
 * Everything here is safe for an agent. Nothing may tell whether a validation or holdout result
 * exists: no status, revision, spend or time of a change, and no filter or order that follows one.
 */
export const feedbackQuerySchema = pageQuerySchema.extend({
  proposalId: tokenSchema.nullable().default(null)
})

export const findingQuerySchema = pageQuerySchema.extend({
  /** Null reads the newest analysis that has finished. */
  analysisId: tokenSchema.nullable().default(null),
  status: z.enum(['supported', 'observation']).nullable().default(null)
})

/** An answer has to fit a tool reply, so it names some runs and counts all of them. */
const RUNS_NAMED = 20
type RunList = { count: number; runIds: string[] }

export type FindingView = Pick<
  PatternSupport,
  | 'status'
  | 'pattern'
  | 'contrast'
  | 'cohort'
  | 'group'
  | 'window'
  | 'inputRevision'
  | 'tasks'
  | 'outcomes'
  | 'coverage'
  | 'metricId'
  | 'effect'
  | 'confounders'
> & {
  supporting: RunList
  /** Runs that speak against it. */
  contrary: RunList
  reasons: { code: string; subject: string | null }[]
  /** What a draft names as its evidence. */
  id: string
  /** Attempts, which say how often it happens but aren't independent. */
  exposures: { present: number; absent: number; unknown: number }
}

export type FindingPage = Page<FindingView> & {
  analysisId: string | null
  /** Tasks and runs that no finding counts, so that a small sample can't pass for a whole one. */
  leftOut: { ungroupedTasks: number; excludedRuns: Record<string, number> }
}

export function listFeedback(
  records: EvaluationRecords,
  projectKey: string,
  query: z.input<typeof feedbackQuerySchema>
): Page<ProposerFeedback> {
  const { proposalId, ...page } = feedbackQuerySchema.parse(query)
  const entries = catalogEntries(records, projectKey, proposalCatalog)
  const { items, ...rest } = pageOf(
    entries,
    page,
    ({ id }) => proposalId === null || id === proposalId
  )
  return {
    ...rest,
    items: items.flatMap(({ id }) => {
      const stored = loadProposal(records, proposalKey(projectKey, id))
      return stored === null ? [] : [proposerFeedback(stored.proposal)]
    })
  }
}

const toRunList = (runIds: readonly string[]): RunList => ({
  count: runIds.length,
  runIds: runIds.slice(0, RUNS_NAMED)
})

function toFindingView(
  finding: Finding,
  id: string,
  exposures: FindingView['exposures']
): FindingView {
  const { groupRuns: _pinned, snapshotDigest: _read, ...rest } = finding
  const { supportingRunIds, contraryRunIds, reasons, ...shown } = rest
  return {
    ...shown,
    id,
    exposures,
    supporting: toRunList(supportingRunIds),
    contrary: toRunList(contraryRunIds),
    reasons: reasons.map(({ code, subject }) => ({ code, subject }))
  }
}

/** In the order of the analysis. Sealed runs were left out before it, and no count says that there were any. */
export function listFindings(
  records: EvaluationRecords,
  projectKey: string,
  query: z.input<typeof findingQuerySchema>
): FindingPage {
  const { analysisId: wanted, status, ...page } = findingQuerySchema.parse(query)
  const analysisId =
    wanted ??
    catalogEntries(records, projectKey, analysisCatalog).findLast(
      ({ finishedAt }) => finishedAt !== null
    )?.id ??
    null
  const stored =
    analysisId === null
      ? null
      : records.state({ projectKey, kind: ANALYSIS_KIND, stateId: analysisId })
  const digests = stored === null ? [] : analysisStateSchema.parse(stored.state).reports
  const reports = digests.map((digest) =>
    patternReportSchema.parse(records.document(projectKey, REPORT_DOCUMENT, digest))
  )
  const entries = reports.flatMap(({ groups }) =>
    groups.flatMap(({ findings, exposures }) => findings.map((entry) => ({ ...entry, exposures })))
  )
  const { items, ...rest } = pageOf(
    entries.toReversed(),
    page,
    (entry) => status === null || entry.status === status
  )
  // every report read the same runs, so what they left out is the same too
  const [first] = reports
  return {
    ...rest,
    items: items.flatMap(({ id, exposures }) => {
      const finding = readFinding(records, projectKey, id)
      return finding === null ? [] : [toFindingView(finding, id, exposures)]
    }),
    analysisId,
    leftOut: {
      ungroupedTasks: first?.ungrouped.tasks ?? 0,
      excludedRuns: first?.excluded ?? {}
    }
  }
}
