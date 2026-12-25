import type { EvaluationRecords } from '../records/evaluation-records'
import type { EvaluationsDb } from '../store/evaluations-db'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { analysisCatalog } from './analysis-record'
import { isScheduleOn } from './analysis-schedule'
import { NOT_LOOKED_FOR } from './pattern-detectors'
import { listFindings } from './proposal-agent-views'
import { proposalCatalog, proposalKey } from './proposal-store'
import { listProposals, proposalDetail } from './proposal-views'
import { catalogEntries } from './record-catalog'

/** A panel message may hold 64 KiB, and one finding can take a few of them. */
export const FINDINGS_SHOWN = 8
const PROPOSALS_SHOWN = 20
const HISTORY_SHOWN = 30

/** For paired devices: what was found can tell what was tested, so they get numbers only. */
export function countImprovements(records: EvaluationRecords, projectKey: string) {
  const proposals = catalogEntries(records, projectKey, proposalCatalog)
  return {
    canManage: false,
    findings: listFindings(records, projectKey, { limit: 1 }).matching,
    confirmed: listFindings(records, projectKey, { limit: 1, status: 'supported' }).matching,
    proposals: proposals.filter(({ status }) => !['dismissed', 'stale'].includes(status)).length
  }
}

export function readFindings(
  db: EvaluationsDb,
  records: EvaluationRecords,
  projectKey: string,
  cursor: string | null
) {
  const analyses = catalogEntries(records, projectKey, analysisCatalog)
  const finished = analyses.findLast(({ finishedAt }) => finishedAt !== null)
  const { items, ...page } = listFindings(records, projectKey, { cursor, limit: FINDINGS_SHOWN })
  return {
    canManage: true,
    hasRule: new OutcomeLedger(db, projectKey).rules().length > 0,
    isWeekly: isScheduleOn(records, projectKey),
    isRunning: analyses.some(({ finishedAt }) => finishedAt === null),
    last: finished ? { window: finished.window, finishedAt: finished.finishedAt } : null,
    notLookedFor: NOT_LOOKED_FOR,
    ...page,
    findings: items.map((finding) => ({
      id: finding.id,
      patternId: finding.pattern.id,
      isConfirmed: finding.status === 'supported',
      taskClass: finding.cohort.taskClass,
      risk: finding.cohort.risk,
      tasks: finding.tasks,
      outcomes: finding.outcomes,
      supporting: finding.supporting,
      contrary: finding.contrary,
      confounders: finding.confounders.map(({ dimension }) => dimension),
      reasons: finding.reasons.filter(({ code }) => code !== 'confounder_listed')
    }))
  }
}

export const readProposals = (
  records: EvaluationRecords,
  projectKey: string,
  cursor: string | null
) => {
  const { items, ...page } = listProposals(records, projectKey, { cursor, limit: PROPOSALS_SHOWN })
  return {
    ...page,
    proposals: items.map(({ id, title, status, proposer, pattern, createdAt }) => ({
      id,
      title,
      status,
      isByAgent: proposer.kind === 'agent',
      patternId: pattern?.id ?? null,
      createdAt
    }))
  }
}

export function readProposal(
  records: EvaluationRecords,
  projectKey: string,
  proposalId: string,
  searchAvailable: boolean
) {
  const detail = proposalDetail(records, proposalKey(projectKey, proposalId))
  if (detail === null) {
    return null
  }
  const { proposal, revision, digest, spend, work } = detail
  const { change, links, history, sources } = proposal
  return {
    id: proposal.id,
    revision,
    digest,
    title: proposal.title,
    status: proposal.status,
    isByAgent: proposal.proposer.kind === 'agent',
    patternId: proposal.pattern?.id ?? null,
    hypothesis: proposal.hypothesis,
    pipeline: proposal.parent.configuration.definition,
    cohort: { taskClass: proposal.cohort.taskClass, risk: proposal.cohort.risk },
    change:
      change.kind === 'objective'
        ? {
            kind: change.kind,
            parts: [...new Set(change.objective.allowedChanges.map(({ kind }) => kind))],
            limits: change.objective.limits
          }
        : change.kind === 'product-code'
          ? { kind: change.kind, body: change.issueDraft.body.slice(0, 4000) }
          : { kind: change.kind },
    searchAvailable: change.kind !== 'objective' || searchAvailable,
    spendLimitMicros: proposal.spendLimitMicros,
    negativeCases: proposal.negativeCases,
    rejectionConditions: proposal.rejectionConditions,
    rollbackTriggers: proposal.rollbackTriggers,
    isEvidenceStale: !sources.some(({ state }) => state === 'current'),
    authorization: proposal.authorization,
    dismissal: proposal.dismissal,
    verdicts: links.verdicts.map(({ id, outcome, offerBlockers }) => ({
      id,
      outcome,
      reasons: offerBlockers.map(({ code, subject }) => ({ code, subject }))
    })),
    spend,
    work: work.map(({ status, result }) => ({
      status,
      refusal: result?.refusal && { code: result.refusal.code, subject: result.refusal.subject }
    })),
    history: history.slice(-HISTORY_SHOWN).map(({ type, at }) => ({ type, at }))
  }
}
