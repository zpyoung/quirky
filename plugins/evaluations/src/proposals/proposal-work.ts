import { DatasetProblem } from '../dataset/case-store'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { sumOrNull } from '../evidence/unit-range'
import { openFolders, spentWithoutResult } from '../experiments/attempt-folders'
import {
  findRecorded,
  loadRecording,
  recordedOrdinals,
  type RecordedStore
} from '../experiments/attempt-recording'
import { EXPERIMENT } from '../experiments/experiment-run'
import { cancelExperiment } from '../experiments/experiment-runner'
import type { LaunchReply } from '../experiments/trial-ports'
import { checkId } from '../search/check-attempts'
import { hasManualSearch, loadManualSearch } from '../search/manual-search'
import { openPlanned, previewPlanned } from '../search/search-opening'
import { searchKey } from '../search/search-run'
import { abandonSearch } from '../search/search-steps'
import { loadProposal, proposalKey } from './proposal-store'
import type { ProposalWork, WorkProgress, WorkRequest } from './proposal-work-ports'
import { proposedSearch } from './proposed-search'
import { storedPlan } from './trial-plan-fit'

const started = (reference: string): LaunchReply => ({ status: 'started', reference })
const refused = (reason: DecisionReason): LaunchReply => ({
  status: 'not-started',
  reason,
  isUnavailable: false
})

/** What people entered for the attempts, also for those without a result. Null once one has no amount. */
const spentOn = (store: RecordedStore, ids: readonly string[]): number | null =>
  sumOrNull(
    ids.flatMap((id) => [
      ...[...recordedOrdinals(store, id)].map(
        (ordinal) => loadRecording(store, id, ordinal)?.spend?.micros ?? null
      ),
      spentWithoutResult(store, id)
    ])
  )

function startSearch(store: RecordedStore, request: WorkRequest, now: number): LaunchReply {
  const { operationId, proposalId, expiresAt } = request
  const { stateId: searchId } = searchKey(store.projectKey, operationId)
  if (hasManualSearch(store, searchId)) {
    return started(searchId)
  }
  if (now > expiresAt) {
    return refused(decisionReason('approval_expired'))
  }
  const proposal = loadProposal(store.records, proposalKey(store.projectKey, proposalId))?.proposal
  const planned = proposal ? proposedSearch(store, proposal, operationId) : null
  if (!planned || !proposal?.authorization) {
    return refused(decisionReason('search_unavailable'))
  }
  try {
    const [reason] = previewPlanned(store, planned, now).reasons
    return reason
      ? refused(reason)
      : started(openPlanned(store, planned, proposal.authorization.actor, now))
  } catch (error) {
    if (error instanceof DatasetProblem) {
      return refused(decisionReason('search_unavailable', error.reason))
    }
    throw error
  }
}

/** The comparison was opened together with its request, so here it can only be looked up. */
function findComparison(store: RecordedStore, { planDigest }: WorkRequest): LaunchReply {
  const plan = storedPlan(store.records, store.projectKey, planDigest ?? '')?.plan
  return plan && findRecorded(store, plan.experimentId)?.value.approval
    ? started(plan.experimentId)
    : refused(decisionReason('experiment_unavailable'))
}

function progressOf(store: RecordedStore, reference: string): WorkProgress {
  const isSearch = hasManualSearch(store, reference)
  const found = isSearch ? loadManualSearch(store, reference) : findRecorded(store, reference)
  if (!found) {
    return { status: 'unknown' }
  }
  if (found.isOpen) {
    return { status: 'running' }
  }
  const ids: string[] = isSearch
    ? Object.keys(loadManualSearch(store, reference).value.checks).map((attemptId) =>
        checkId(reference, attemptId)
      )
    : [reference]
  // Someone may have worked in a folder that nobody took the result of.
  const isAnyoneAtWork = ids.some((id) => openFolders(store, id).length > 0)
  return { status: 'ended', chargedMicros: isAnyoneAtWork ? null : spentOn(store, ids) }
}

/**
 * Carries out what a person authorized, as a search or an experiment that people feed. It starts no
 * agent, so nothing is spent before a person makes an attempt.
 */
export const authorizedWork = (store: RecordedStore): ProposalWork => ({
  start: async (request) =>
    request.kind === 'search'
      ? startSearch(store, request, Date.now())
      : findComparison(store, request),
  find: async (operationId) => {
    const { stateId: searchId } = searchKey(store.projectKey, operationId)
    return hasManualSearch(store, searchId) ? started(searchId) : { status: 'missing' }
  },
  observe: async (reference) => progressOf(store, reference),
  stop: async (_operationId, reference) => {
    const now = Date.now()
    if (!hasManualSearch(store, reference)) {
      cancelExperiment(
        store.records,
        { projectKey: store.projectKey, kind: EXPERIMENT, stateId: reference },
        decisionReason('experiment_cancelled', reference),
        now
      )
    } else if (loadManualSearch(store, reference).isOpen) {
      abandonSearch(store, reference, now)
    }
  }
})
