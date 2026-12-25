import { z } from 'zod'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import { decisionReasonSchema, epochMsSchema, sha256Schema } from '../evidence/evidence-records'
import { searchObjectiveSchema } from '../evidence/search-objective'
import type {
  EvaluationRecords,
  Send,
  SendChange,
  StateKey,
  StoredState
} from '../records/evaluation-records'
import { developmentScoreSchema } from './search-score'
import type { DeliveredDraft } from './attempt-events'
import type { DigestArtifact } from './draft-validation'
import { draftOperationId, operationState, scoreOperationId } from './search-budget'
import { foldSearch, type SearchEvent } from './search-fold'
import type { SearchInputs } from './search-outcome'
import { searchPolicySchema } from './search-policy'
import { searchRequestSchema, type SearchRequest } from './search-ports'
import { isHardStop, searchStateSchema, type SearchAttempt, type SearchState } from './search-state'

const SEARCH = 'search'
const PLAN_DOCUMENT = 'search-plan'
/** Every readable draft, also the refused ones, under the `draftDigest` of its attempt. */
export const DRAFT_DOCUMENT = 'search-draft'

/** What the search was opened with. Its digest is the search's document digest. */
const searchPlanSchema = z.strictObject({
  version: z.literal(1),
  objective: searchObjectiveSchema,
  baselineArtifact: z.json(),
  policy: searchPolicySchema,
  baselineScore: developmentScoreSchema
})

export type SearchPlan = Omit<z.infer<typeof searchPlanSchema>, 'baselineArtifact'> & {
  baselineArtifact: JsonValue
}

const draftDocumentSchema = z.strictObject({
  draft: z.json(),
  artifact: z.json(),
  protectedInputs: z.record(z.string(), z.string())
})

export function deliveredDraft(
  records: EvaluationRecords,
  projectKey: string,
  digest: string
): DeliveredDraft {
  return draftDocumentSchema.parse(records.document(projectKey, DRAFT_DOCUMENT, digest))
}

export type SearchRun = { records: EvaluationRecords; key: StateKey; inputs: SearchInputs }

const workNoteSchema = z.strictObject({
  /** The limit that the work reached, which is why it was stopped. */
  brokenLimit: z.enum(['time_limit', 'cost_limit']).nullable(),
  /** When we learned that nothing runs any more. */
  endedAt: epochMsSchema.nullable(),
  /** Why its result was refused. For the owner only, because it may name sealed evidence. */
  refusals: z.array(decisionReasonSchema)
})

/** What a send row remembers about work that did start. */
export type WorkNote = z.infer<typeof workNoteSchema>

export const NEW_WORK: WorkNote = { brokenLimit: null, endedAt: null, refusals: [] }

export function workNote({ status, reply }: Send): WorkNote {
  return status === 'unknown' ? NEW_WORK : workNoteSchema.parse(reply)
}

export const isOpenSend = ({ status }: Send): boolean => status !== 'closed'

/** One operation ID names one search, so a repeated request finds it. */
export function searchKey(projectKey: string, operationId: string): StateKey {
  const digest = canonicalDigest(SEARCH, [projectKey, operationId])
  return searchKeyOf(projectKey, `search_${digest.slice(0, 40)}`)
}

export const searchKeyOf = (projectKey: string, searchId: string): StateKey => ({
  projectKey,
  kind: SEARCH,
  stateId: searchId
})

const OPERATION_PREFIX = 'evaluations:'

export function sendOperationId(budgetOperationId: string): string {
  return `${OPERATION_PREFIX}${budgetOperationId}`
}

export function budgetOperationId({ operationId }: Pick<Send, 'operationId'>): string {
  return operationId.slice(OPERATION_PREFIX.length)
}

export function searchPlanDigest(plan: SearchPlan): string {
  return canonicalDigest(PLAN_DOCUMENT, plan)
}

export function storeSearchPlan(
  records: EvaluationRecords,
  projectKey: string,
  plan: SearchPlan,
  now: number
): void {
  records.putDocument(projectKey, PLAN_DOCUMENT, searchPlanDigest(plan), plan, now)
}

export function openSearchRun(
  records: EvaluationRecords,
  digestArtifact: DigestArtifact,
  key: StateKey
): { run: SearchRun; stored: StoredState } | null {
  const stored = records.state(key)
  if (stored === null) {
    return null
  }
  const digest = sha256Schema.parse(stored.documentDigest)
  const plan = searchPlanSchema.parse(records.document(key.projectKey, PLAN_DOCUMENT, digest))
  if (searchPlanDigest(plan) !== digest) {
    throw new Error('search_plan_changed')
  }
  const { objective, baselineArtifact } = plan
  return { run: { records, key, inputs: { objective, baselineArtifact, digestArtifact } }, stored }
}

/** Reloads, applies and saves in one transaction, so nothing is decided on an old copy. */
export function changeSearch<T>(
  { records, key }: SearchRun,
  now: number,
  change: (current: { state: SearchState; sends: readonly Send[] }) => {
    state: SearchState
    result: T
    isOpen?: boolean
  }
): T {
  return records.transaction(() => {
    const stored = records.state(key)
    if (stored === null) {
      throw new Error('search_unknown')
    }
    const before = searchStateSchema.parse(stored.state)
    const { state, result, isOpen } = change({ state: before, sends: records.sends(key) })
    if (state !== before || isOpen === false) {
      // a state that can't be read again would end every later step, and a cancel too
      searchStateSchema.parse(state)
      records.saveState(key, stored.revision, { state, isOpen: isOpen ?? true, at: now })
    }
    return result
  })
}

export type OpenWork = {
  state: SearchState
  send: Send
  sends: readonly Send[]
  request: SearchRequest
  attempt: SearchAttempt
}

/** A null row stays as it is. */
export type Settled = { state: SearchState; row: SendChange | null }

/** Folds what an answer means and updates its row together. Null when the row is already closed. */
export function changeWork<T = null>(
  run: SearchRun,
  operationId: string,
  now: number,
  change: (open: OpenWork) => Settled & { result?: T }
): T | null {
  return changeSearch<T | null>(run, now, ({ state, sends }) => {
    const send = sends.find((row) => row.operationId === operationId)
    if (!send || send.status === 'closed') {
      return { state, result: null }
    }
    const { row, result = null, state: next } = change(openWork(state, sends, send))
    if (row !== null) {
      run.records.moveSend(run.key.projectKey, operationId, send.status, row)
    }
    return { state: next, result }
  })
}

export function openWork(state: SearchState, sends: readonly Send[], send: Send): OpenWork {
  const request = searchRequestSchema.parse(send.request)
  return { state, sends, send, request, attempt: state.attempts[send.subjectId] }
}

/** Its attempt still waits for the result of this very request. */
export function isExpected({ state, attempt, send }: OpenWork): boolean {
  const current = attempt.candidate === null ? draftOperationId(attempt) : scoreOperationId(attempt)
  const status = operationState(state.budget, current)
  return (
    ['drafting', 'scoring', 'uncertain'].includes(attempt.state) &&
    (status === 'dispatched' || status === 'uncertain') &&
    current === budgetOperationId(send)
  )
}

export function canStartChecks(state: SearchState): boolean {
  return state.phase === 'searching' || (state.phase === 'stopping' && !isHardStop(state))
}

/** False once the search stopped or the lease ran out, and then the work has to end. */
export function isWanted(open: OpenWork): boolean {
  const { state, attempt, request } = open
  return (
    isExpected(open) &&
    attempt.state !== 'uncertain' &&
    (request.kind === 'draft' ? state.phase === 'searching' : canStartChecks(state))
  )
}

/** What the request works on: the parent for a draft, and the draft itself for a check. */
export function artifactFor(
  run: SearchRun,
  { state, attempt, request }: Pick<OpenWork, 'state' | 'attempt' | 'request'>
): JsonValue {
  const { records, key, inputs } = run
  if (request.kind === 'draft' && attempt.parentAttemptId === null) {
    return inputs.baselineArtifact
  }
  const { draftDigest } =
    request.kind === 'draft' && attempt.parentAttemptId !== null
      ? state.attempts[attempt.parentAttemptId]
      : attempt
  return deliveredDraft(records, key.projectKey, draftDigest ?? '').artifact
}

export function foldOrThrow(
  { inputs }: SearchRun,
  state: SearchState,
  event: SearchEvent
): SearchState {
  const { state: next, outcome } = foldSearch(inputs, state, event)
  if (!outcome.ok) {
    const codes = outcome.reasons.map(({ code, subject }) => `${code}:${subject ?? ''}`).join(' ')
    throw new Error(`search_event_refused:${event.type}:${codes}`)
  }
  return next
}
