import { answer } from '../dataset/dataset-commands'
import type { Actor } from '../evidence/evidence-records'
import type { RecordedStore } from '../experiments/attempt-recording'
import { storedVerdicts } from '../experiments/experiment-results'
import type { EvaluationRecords } from '../records/evaluation-records'
import { knownWithdrawal } from '../search/frontier-store'
import { hasManualSearch } from '../search/manual-search'
import { previewPlanned } from '../search/search-opening'
import { describeSearch } from '../search/search-pages'
import type { EvaluationsDb } from '../store/evaluations-db'
import { OutcomeLedger } from '../outcomes/outcome-ledger'
import { analysisCatalog } from './analysis-record'
import { isScheduleOn } from './analysis-schedule'
import { NOT_LOOKED_FOR } from './pattern-detectors'
import { listFindings } from './proposal-agent-views'
import { UNSTARTED } from './proposal-lifecycle'
import type { Proposal } from './proposal-record'
import { loadProposal, proposalCatalog, proposalKey } from './proposal-store'
import { listProposals, proposalDetail } from './proposal-views'
import { proposedSearch } from './proposed-search'
import { catalogEntries } from './record-catalog'
import { familyGroupingOf, taskFamiliesOf } from './task-families'
import { previewComparison, searchOf } from './shortlist-comparison'
import type { PatternContrast } from './task-units'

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
    families: taskFamiliesOf(db, projectKey).map(({ familyId, issueKeys }) => ({
      familyId,
      issueKeys
    })),
    familyRevision: familyGroupingOf(db, projectKey)?.revision ?? 0,
    isWeekly: isScheduleOn(records, projectKey),
    isRunning: analyses.some(({ finishedAt }) => finishedAt === null),
    last: finished ? { window: finished.window, finishedAt: finished.finishedAt } : null,
    notLookedFor: NOT_LOOKED_FOR,
    ...page,
    findings: items.map((finding) => ({
      id: finding.id,
      patternId: finding.pattern.id,
      contrast: finding.contrast,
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

/** What a person approves the money for. Nothing is shown once the search has started. */
async function searchPreview(store: RecordedStore, proposal: Proposal, now: number) {
  const planned = UNSTARTED.includes(proposal.status)
    ? proposedSearch(store, proposal, 'preview')
    : null
  return planned && answer(async () => previewPlanned(store, planned, now))
}

/** The search as its own page shows it, so that the two never say different things. */
function searchSummary(store: RecordedStore, searchId: string | null) {
  if (searchId === null || !hasManualSearch(store, searchId)) {
    return null
  }
  const { state, drafts } = describeSearch(store, searchId)
  return { searchId, state, drafts }
}

/** By verdict. A result can stop counting after it was brought back here, and the record keeps it. */
function withdrawalsOf({ records, projectKey }: RecordedStore, { links }: Pick<Proposal, 'links'>) {
  const verdicts = links.planDigests.flatMap((plan) => storedVerdicts(records, projectKey, plan))
  return new Map(
    verdicts.map(({ id, basis, candidate }) => [
      id,
      knownWithdrawal(records, projectKey, { basis, result: candidate })
    ])
  )
}

export async function readProposal(
  store: RecordedStore,
  proposalId: string,
  actor: Actor,
  now: number
) {
  const { records, projectKey } = store
  const key = proposalKey(projectKey, proposalId)
  const detail = proposalDetail(records, key)
  const stored = loadProposal(records, key)
  if (detail === null || stored === null) {
    return null
  }
  const { proposal, revision, digest, spend, work } = detail
  const { change, links, history, sources } = proposal
  const withdrawals = withdrawalsOf(store, proposal)
  const contrast: PatternContrast | null = sources.at(0)?.contrast ?? null
  return {
    id: proposal.id,
    revision,
    digest,
    title: proposal.title,
    status: proposal.status,
    isByAgent: proposal.proposer.kind === 'agent',
    patternId: proposal.pattern?.id ?? null,
    contrast,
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
    searchAvailable: proposedSearch(store, stored.proposal, 'preview') !== null,
    searchPreview: await searchPreview(store, stored.proposal, now),
    search: searchSummary(store, searchOf(store, key)),
    comparison: await answer(async () => ({
      preview: previewComparison(store, key, { actor, now })
    })),
    spendLimitMicros: proposal.spendLimitMicros,
    negativeCases: proposal.negativeCases,
    rejectionConditions: proposal.rejectionConditions,
    rollbackTriggers: proposal.rollbackTriggers,
    isEvidenceStale: !sources.some(({ state }) => state === 'current'),
    authorization: proposal.authorization,
    dismissal: proposal.dismissal,
    verdicts: links.verdicts.map(({ id, outcome, offerBlockers }) => ({
      outcome,
      withdrawal: withdrawals.get(id) ?? null,
      reasons: offerBlockers.map(({ code, subject }) => ({ code, subject }))
    })),
    spend,
    work: work.map(({ kind, status, reference, result }) => ({
      kind,
      status,
      reference,
      refusal: result?.refusal && { code: result.refusal.code, subject: result.refusal.subject }
    })),
    history: history.slice(-HISTORY_SHOWN).map(({ type, at }) => ({ type, at }))
  }
}
