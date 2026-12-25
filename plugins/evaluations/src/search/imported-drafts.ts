import { DatasetProblem } from '../dataset/case-store'
import type { Actor } from '../evidence/evidence-records'
import type { RecordedStore } from '../experiments/attempt-recording'
import { draftDigestOf, type DeliveredDraft } from './attempt-events'
import {
  haveCasesChanged,
  loadManualSearch,
  saveManualSearch,
  searchState,
  startedSearch
} from './manual-search'
import { draftCandidate, protectedInputs, type DraftFile } from './search-file'
import type { SearchPorts } from './search-ports'
import { deliveredDraft, DRAFT_DOCUMENT, searchKeyOf } from './search-run'
import type { SearchAttempt } from './search-state'

const PREFIX = 'person:'

/** The attempt that waits for someone to bring its draft. */
export function draftingAttempt(store: RecordedStore, searchId: string): SearchAttempt | null {
  const state = searchState(store, searchId)
  return state?.phase === 'searching'
    ? (Object.values(state.attempts).find((attempt) => attempt.state === 'drafting') ?? null)
    : null
}

const sendsOf = ({ records, projectKey }: RecordedStore, searchId: string) =>
  records.sends(searchKeyOf(projectKey, searchId))

/** Lets the next step look at once, instead of when the row is due. */
export function lookNow(store: RecordedStore, searchId: string, attemptId: string): void {
  for (const { operationId, subjectId, status } of sendsOf(store, searchId)) {
    if (subjectId === attemptId && status === 'running') {
      store.records.moveSend(store.projectKey, operationId, status, { status, dueAt: Date.now() })
    }
  }
}

/** One draft for each brief, saved before anything looks at it. A repeat changes nothing. */
export function addDraft(
  store: RecordedStore,
  searchId: string,
  { attemptId, file, by }: { attemptId: string; file: DraftFile; by: Actor }
): void {
  const { records, projectKey } = store
  records.transaction(() => {
    const { value } = startedSearch(store, searchId)
    if (haveCasesChanged(store, value)) {
      throw new DatasetProblem('search_cases_changed')
    }
    if (draftingAttempt(store, searchId)?.attemptId !== attemptId) {
      throw new DatasetProblem('brief_replaced')
    }
    const delivered: DeliveredDraft = {
      draft: draftCandidate(value.file, attemptId, file.artifact),
      artifact: file.artifact,
      protectedInputs: protectedInputs(value.file, value.start.objective.dataset)
    }
    const digest = draftDigestOf(delivered)
    if (digest === null) {
      throw new DatasetProblem('draft_too_large')
    }
    const earlier = Object.hasOwn(value.drafts, attemptId) ? value.drafts[attemptId] : null
    if (earlier !== null) {
      if (earlier.digest === digest) {
        return
      }
      throw new DatasetProblem('brief_replaced')
    }
    const at = Date.now()
    records.putDocument(projectKey, DRAFT_DOCUMENT, digest, delivered, at)
    saveManualSearch(store, searchId, (current) => ({
      ...current,
      drafts: { ...current.drafts, [attemptId]: { digest, name: file.name, by, at } }
    }))
    lookNow(store, searchId, attemptId)
  })
}

/**
 * Starts no agent: the worker is whoever brings a file. A request has started once it is stored,
 * and goes on until its draft arrives or the search stops waiting for it.
 */
export function importedDrafts(store: RecordedStore, searchId: string): SearchPorts['worker'] {
  return {
    nature: 'measured',
    enforcesLimits: false,
    isAvailable: async () => true,
    start: async ({ brief }) => ({ status: 'started', reference: `${PREFIX}${brief.attemptId}` }),
    find: async (operationId) => {
      const send = sendsOf(store, searchId).find((row) => row.operationId === operationId)
      return send
        ? { status: 'started', reference: `${PREFIX}${send.subjectId}` }
        : { status: 'missing' }
    },
    observe: async (reference) => {
      const attemptId = reference.slice(PREFIX.length)
      const { drafts } = loadManualSearch(store, searchId).value
      const draft = Object.hasOwn(drafts, attemptId) ? drafts[attemptId] : null
      const asked = sendsOf(store, searchId).find((row) => row.reference === reference)
      if (asked && !draft && draftingAttempt(store, searchId)?.attemptId === attemptId) {
        return { status: 'running', startedAt: asked.createdAt, cost: null }
      }
      // Nobody measures what drafting costs or how long it takes, so no later answer knows more.
      return {
        status: 'ended',
        cost: null,
        quality: 'unavailable',
        activeMs: null,
        isFinal: true,
        output: draft && deliveredDraft(store.records, store.projectKey, draft.digest)
      }
    },
    stop: async () => ({ ended: true })
  }
}
