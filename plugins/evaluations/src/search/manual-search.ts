import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { datasetDigest } from '../dataset/experiment-basis'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { searchObjectiveSchema } from '../evidence/search-objective'
import type { RecordedStore } from '../experiments/attempt-recording'
import type { StateKey } from '../records/evaluation-records'
import { digestArtifact, searchFileSchema, type SearchFile } from './search-file'
import { canStartChecks, deliveredDraft, openSearchRun, searchKey, searchKeyOf } from './search-run'
import { BASELINE_ATTEMPT_ID } from './search-score'
import { searchStateSchema, type SearchState } from './search-state'

/**
 * Beside each search that a person feeds, under the same ID. It exists before the search does,
 * which can only start once its baseline has a score.
 */
export const MANUAL_SEARCH = 'manual-search'

const checkSchema = z.strictObject({
  /** The dataset's own ID for the attempts of this one candidate. */
  datasetExperimentId: tokenSchema,
  /** The person doesn't want to wait for the attempts that are missing. */
  scoresWhatIsThere: z.boolean(),
  at: epochMsSchema
})

const manualSearchSchema = z.strictObject({
  version: z.literal(1),
  operationId: tokenSchema,
  file: searchFileSchema,
  addedBy: actorSchema,
  /** Null until a person starts it. The goal can't change after that. */
  start: z
    .strictObject({ objective: searchObjectiveSchema, by: actorSchema, at: epochMsSchema })
    .nullable(),
  /** By attempt ID. Each candidate is registered with the dataset once, before any attempt. */
  checks: z.record(tokenSchema, checkSchema),
  /** What a person brought, by attempt ID. */
  drafts: z.record(
    tokenSchema,
    z.strictObject({ digest: sha256Schema, name: z.string(), by: actorSchema, at: epochMsSchema })
  ),
  /** Why it ended before the search itself could start. */
  refusals: z.array(decisionReasonSchema)
})

export type ManualSearch = z.infer<typeof manualSearchSchema>
export type StartedSearch = ManualSearch & { start: NonNullable<ManualSearch['start']> }

const manualKey = (
  { projectKey }: Pick<RecordedStore, 'projectKey'>,
  stateId: string
): StateKey => ({
  projectKey,
  kind: MANUAL_SEARCH,
  stateId
})

export function loadManualSearch(store: RecordedStore, searchId: string) {
  const stored = store.records.state(manualKey(store, searchId))
  if (!stored) {
    throw new DatasetProblem('search_not_found')
  }
  return { ...stored, value: manualSearchSchema.parse(stored.state) }
}

export function startedSearch(store: RecordedStore, searchId: string) {
  const loaded = loadManualSearch(store, searchId)
  const { value } = loaded
  if (value.start === null) {
    throw new DatasetProblem('search_not_started')
  }
  return { ...loaded, value: { ...value, start: value.start } satisfies StartedSearch }
}

/** Call it in a transaction, and only with what was loaded there. */
export function saveManualSearch(
  store: RecordedStore,
  searchId: string,
  change: (value: ManualSearch) => ManualSearch,
  isOpen = true
): void {
  const { value, revision } = loadManualSearch(store, searchId)
  store.records.saveState(manualKey(store, searchId), revision, {
    state: change(value),
    isOpen,
    at: Date.now()
  })
}

export function addManualSearch(
  store: RecordedStore,
  { operationId, file, by }: { operationId: string; file: SearchFile; by: Actor }
): string {
  const { stateId } = searchKey(store.projectKey, operationId)
  const state: ManualSearch = {
    version: 1,
    operationId,
    file,
    addedBy: by,
    start: null,
    checks: {},
    drafts: {},
    refusals: []
  }
  store.records.openState(manualKey(store, stateId), {
    documentDigest: null,
    state,
    at: Date.now()
  })
  return stateId
}

export function removeManualSearch(store: RecordedStore, searchId: string): void {
  store.records.transaction(() => {
    if (loadManualSearch(store, searchId).value.start !== null) {
      throw new DatasetProblem('search_already_started')
    }
    store.records.removeState(manualKey(store, searchId))
  })
}

export function refuseSearch(
  store: RecordedStore,
  searchId: string,
  refusals: DecisionReason[]
): void {
  store.records.transaction(() => {
    if (loadManualSearch(store, searchId).isOpen) {
      saveManualSearch(store, searchId, (value) => ({ ...value, refusals }), false)
    }
  })
}

/** Null until the baseline has its score. */
export function searchState(store: RecordedStore, searchId: string): SearchState | null {
  const stored = store.records.state(searchKeyOf(store.projectKey, searchId))
  return stored && searchStateSchema.parse(stored.state)
}

export function openedSearch(store: RecordedStore, searchId: string) {
  return openSearchRun(store.records, digestArtifact, searchKeyOf(store.projectKey, searchId))
}

/** The attempt whose tries are wanted now: the baseline's first, then those of one draft at a time. */
export function awaitedCheck(store: RecordedStore, searchId: string): string | null {
  const { value, isOpen } = loadManualSearch(store, searchId)
  const state = searchState(store, searchId)
  if (!isOpen || value.start === null) {
    return null
  }
  if (state === null) {
    return BASELINE_ATTEMPT_ID
  }
  if (!canStartChecks(state)) {
    return null
  }
  const scoring = Object.values(state.attempts).find((attempt) => attempt.state === 'scoring')
  return scoring && Object.hasOwn(value.checks, scoring.attemptId) ? scoring.attemptId : null
}

/** Whether the development cases are no longer the ones of this search, or one was erased. */
export function haveCasesChanged(
  { datasets: { partitions, experiments } }: RecordedStore,
  { start, checks }: StartedSearch
): boolean {
  const members = partitions.list()[0]?.members ?? []
  const digests = members
    .filter(({ partition }) => partition === 'development')
    .map(({ digest }) => digest)
  return (
    datasetDigest('search', digests) !== start.objective.developmentDigest ||
    Object.values(checks).some(
      ({ datasetExperimentId }) => experiments.get(datasetExperimentId).unreplayableReason !== null
    )
  )
}

export function artifactOf(
  { records, projectKey }: RecordedStore,
  { file, drafts }: ManualSearch,
  attemptId: string
): JsonValue {
  if (attemptId === BASELINE_ATTEMPT_ID) {
    return file.baseline.artifact
  }
  if (!Object.hasOwn(drafts, attemptId)) {
    throw new DatasetProblem('draft_not_found')
  }
  return deliveredDraft(records, projectKey, drafts[attemptId].digest).artifact
}

export const candidateName = ({ file, drafts }: ManualSearch, attemptId: string): string =>
  Object.hasOwn(drafts, attemptId) ? drafts[attemptId].name : file.baseline.name
