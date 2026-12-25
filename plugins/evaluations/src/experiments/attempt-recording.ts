import { z } from 'zod'
import { DatasetProblem, holdsSealedCases } from '../dataset/case-store'
import type { Datasets } from '../dataset/dataset-commands'
import { caseChangeSchema } from '../dataset/evaluation-case'
import { actorSchema, epochMsSchema, sha256Schema, tokenSchema } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { openRecords } from '../records/sealed-records'
import { recordedPlanSchema } from './recorded-plan'

/** What a person says about an attempt. Null is unknown, never zero. */
export const attemptStatementSchema = z.strictObject({
  ended: z.enum(['answered', 'timed-out']),
  durationMs: z.number().int().nonnegative().nullable(),
  spend: z
    .strictObject({ currency: z.literal('USD'), micros: z.number().int().nonnegative() })
    .nullable(),
  isNewSession: z.boolean(),
  environment: z.string().trim().min(1).max(500).nullable(),
  providers: z.string().trim().min(1).max(500).nullable(),
  repair: z
    .strictObject({
      failedChecks: z.number().int().min(0).max(100),
      resetSteps: z.array(z.number().int().min(1).max(100)).max(100)
    })
    .nullable()
})

const recordingSchema = attemptStatementSchema.extend({
  /** Digest of what the participant got. Erasing a case finds its attempts by it. */
  input: sha256Schema,
  operationId: tokenSchema,
  /** Null when the participant changed nothing. */
  change: caseChangeSchema.nullable(),
  by: actorSchema,
  at: epochMsSchema
})

/**
 * Beside each experiment that a person feeds, under the same ID and from before its approval. The
 * plan and the ledger have no place for the file, its texts or the dataset's own ID.
 */
export const RECORDED_EXPERIMENT = 'recorded-experiment'
const recordedExperimentSchema = z.strictObject({
  version: z.literal(1),
  operationId: tokenSchema,
  file: recordedPlanSchema,
  addedBy: actorSchema,
  /** Null until it is approved, and always for the sample. */
  approval: z
    .strictObject({ datasetExperimentId: tokenSchema, by: actorSchema, at: epochMsSchema })
    .nullable(),
  /** The person doesn't want to wait for the attempts that are missing. */
  scoresWhatIsThere: z.boolean(),
  isSample: z.boolean()
})

export type AttemptStatement = z.infer<typeof attemptStatementSchema>
export type AttemptRecording = z.infer<typeof recordingSchema>
export type RecordedExperiment = z.infer<typeof recordedExperimentSchema>
export type RecordedStore = {
  datasets: Pick<Datasets, 'cases' | 'partitions' | 'workspaces' | 'experiments' | 'vault'>
  records: EvaluationRecords
  projectKey: string
}

export function recordedStore(datasets: RecordedStore['datasets']): RecordedStore {
  const { store, projectKey } = datasets.cases
  return { datasets, records: openRecords(store, datasets.vault), projectKey }
}

export const recordedKey = (
  { projectKey }: Pick<RecordedStore, 'projectKey'>,
  stateId: string
): StateKey => ({
  projectKey,
  kind: RECORDED_EXPERIMENT,
  stateId
})

export function findRecorded(
  store: { records: Pick<EvaluationRecords, 'state'>; projectKey: string },
  stateId: string
) {
  const stored = store.records.state(recordedKey(store, stateId))
  return stored && { ...stored, value: recordedExperimentSchema.parse(stored.state) }
}

export function loadRecorded(store: RecordedStore, stateId: string) {
  const found = findRecorded(store, stateId)
  if (!found) {
    throw new DatasetProblem('experiment_not_found')
  }
  return found
}

export function saveRecorded(
  store: RecordedStore,
  stateId: string,
  revision: number,
  state: RecordedExperiment,
  isOpen = true
): void {
  store.records.saveState(recordedKey(store, stateId), revision, { state, isOpen, at: Date.now() })
}

const recordingPlace = (experimentId: string): string => `${experimentId}/recording`

/** Wave 2's table, because erasing a case already erases what it holds of the case. */
export function saveRecording(
  { datasets: { cases, vault }, projectKey }: RecordedStore,
  experimentId: string,
  ordinal: number,
  recording: AttemptRecording
): void {
  cases.store.db
    .prepare(
      `INSERT INTO reviewer_recordings(project_key, review_id, ordinal, recording)
       VALUES (?, ?, ?, ?)`
    )
    .run(
      projectKey,
      experimentId,
      ordinal,
      vault.seal(
        JSON.stringify(recordingSchema.parse(recording)),
        recordingPlace(experimentId),
        !holdsSealedCases(cases.store)
      )
    )
}

const inExperiment = 'FROM reviewer_recordings WHERE project_key = ? AND review_id = ?'

/** One at a time, because each can hold a large change. Null when nobody took it or it was erased. */
export function loadRecording(
  { datasets: { cases, vault }, projectKey }: RecordedStore,
  experimentId: string,
  ordinal: number
): AttemptRecording | null {
  const row = cases.store.db
    .prepare(`SELECT recording ${inExperiment} AND ordinal = ?`)
    .get(projectKey, experimentId, ordinal)
  return row === undefined
    ? null
    : recordingSchema.parse(
        JSON.parse(
          vault.unseal(
            z.object({ recording: z.string() }).parse(row).recording,
            recordingPlace(experimentId)
          )
        )
      )
}

/** The places in the schedule that have a result. */
export function recordedOrdinals(
  { datasets: { cases }, projectKey }: RecordedStore,
  experimentId: string
): Set<number> {
  return new Set(
    cases.store.db
      .prepare(`SELECT ordinal ${inExperiment}`)
      .all(projectKey, experimentId)
      .map((row) => z.object({ ordinal: z.number() }).parse(row).ordinal)
  )
}
