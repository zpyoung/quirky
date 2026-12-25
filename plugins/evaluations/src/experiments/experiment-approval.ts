import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { rolledBack } from '../records/rolled-back'
import {
  loadRecorded,
  recordedKey,
  saveRecorded,
  type RecordedExperiment,
  type RecordedStore
} from './attempt-recording'
import { experimentKey, openRun } from './experiment-run'
import { openExperiment } from './experiment-runner'
import {
  armConfiguration,
  casesOf,
  experimentDraft,
  recordedArms,
  unjudgeable,
  type RecordedArm,
  type RecordedCase,
  type RecordedPlan
} from './recorded-plan'

/** What the person who approves has to see, because it can't change afterwards. */
export type PlanPreview = {
  /** Approve with this. It covers the file and the cases that it will run on. */
  digest: string
  cases: number
  families: number
  attempts: number
  /** Any reason here refuses the plan. */
  reasons: DecisionReason[]
  advisories: DecisionReason[]
}

export const subjectOf = (arm: RecordedArm): string => configurationDigest(armConfiguration(arm))

/** By arm ID. */
export const subjectsOf = (file: RecordedPlan): Map<string, string> =>
  new Map(recordedArms(file).map((arm) => [arm.id, subjectOf(arm)]))

/** For evaluators only: the cases of an experiment, which say what each one is about. */
export function evaluatorCases(
  { datasets }: RecordedStore,
  datasetExperimentId: string
): RecordedCase[] {
  return datasets.experiments
    .evaluatorTasks(datasetExperimentId)
    .map(({ taskId, inputDigest, body, facts: { family, label, taskClass, risk } }) => ({
      taskId,
      inputDigest,
      family,
      label,
      taskClass,
      risk,
      checks: body?.answers.checks ?? null
    }))
}

/** Call it in a transaction: it registers the cases, which can't be taken back on its own. */
export function draftPlan(
  store: RecordedStore,
  file: RecordedPlan,
  shortlistDigest: string | null = null
) {
  const { partitions, experiments } = store.datasets
  const [freeze] = partitions.list()
  if (!freeze) {
    throw new DatasetProblem('no_freeze')
  }
  const { experimentId: datasetExperimentId } = experiments.register(
    freeze.freezeId,
    file.purpose,
    file.candidates.map(subjectOf),
    subjectOf(file.baseline)
  )
  const dataset = experiments.dataset(datasetExperimentId)
  const cases = casesOf(file, evaluatorCases(store, datasetExperimentId))
  return {
    datasetExperimentId,
    draft: experimentDraft(file, store.projectKey, dataset, cases, shortlistDigest),
    digest: planDigest(file, dataset, cases),
    cases: cases.length,
    families: new Set(cases.map(({ family }) => family)).size,
    attempts: cases.length * file.repetitions * (1 + file.candidates.length),
    reasons: cases.length === 0 ? [decisionReason('no_matching_cases')] : unjudgeable(file, cases)
  }
}

const openDraft = (
  { records, projectKey }: RecordedStore,
  operationId: string,
  draft: unknown,
  now: number
) =>
  openExperiment(
    records,
    { nature: 'measured', enforcesLimits: false },
    { projectKey, operationId, draft },
    now
  )

/** Call it in a transaction, for the same reason. */
function openPlan(
  store: RecordedStore,
  { file, operationId }: RecordedExperiment,
  now: number
): PlanPreview & { datasetExperimentId: string } {
  const { draft, reasons, ...drafted } = draftPlan(store, file)
  const result = openDraft(store, operationId, draft, now)
  const opened = result.ok ? openRun(store.records, result.key) : null
  return {
    ...drafted,
    reasons: drafted.cases === 0 || result.ok ? reasons : [...reasons, ...result.reasons],
    advisories: opened?.run.frozen.advisories ?? []
  }
}

function planDigest(file: RecordedPlan, dataset: unknown, cases: readonly RecordedCase[]): string {
  return canonicalDigest('recorded-plan', [
    file,
    dataset,
    cases.map(({ inputDigest }) => inputDigest).toSorted()
  ])
}

/** Opens the plan and takes it back, so it shows exactly what an approval would do now. */
export function previewPlan(
  store: RecordedStore,
  recorded: RecordedExperiment,
  now: number
): PlanPreview {
  const { datasetExperimentId: _id, ...preview } = rolledBack(store.records, () =>
    openPlan(store, recorded, now)
  )
  return preview
}

/** Everything or nothing. A repeat finds the plan that is already approved. */
export function approvePlan(
  store: RecordedStore,
  experimentId: string,
  { shownDigest, by }: { shownDigest: string; by: Actor },
  now: number
): void {
  store.records.transaction(() => {
    const { value, revision } = loadRecorded(store, experimentId)
    if (value.approval !== null || value.isSample) {
      return
    }
    const { digest, reasons, datasetExperimentId } = openPlan(store, value, now)
    if (digest !== shownDigest) {
      throw new DatasetProblem('plan_changed')
    }
    if (reasons.length > 0) {
      throw new DatasetProblem('plan_refused')
    }
    const approval = { datasetExperimentId, by, at: now }
    saveRecorded(store, experimentId, revision, { ...value, approval })
  })
}

/** The file waits for its approval. The experiment later gets the same ID. */
export function addPlan(
  store: RecordedStore,
  { operationId, file, by }: { operationId: string; file: RecordedPlan; by: Actor },
  now: number
): string {
  const { stateId } = experimentKey(store.projectKey, operationId)
  const state: RecordedExperiment = {
    version: 1,
    operationId,
    file,
    addedBy: by,
    approval: null,
    scoresWhatIsThere: false,
    isSample: false
  }
  store.records.openState(recordedKey(store, stateId), { documentDigest: null, state, at: now })
  return stateId
}

/** Adds a plan that a person has already approved elsewhere. Call it in the transaction that drafts it. */
export function openApprovedPlan(
  store: RecordedStore,
  { operationId, file, by }: { operationId: string; file: RecordedPlan; by: Actor },
  {
    draft,
    datasetExperimentId
  }: Pick<ReturnType<typeof draftPlan>, 'draft' | 'datasetExperimentId'>,
  now: number
): DecisionReason[] {
  const experimentId = addPlan(store, { operationId, file, by }, now)
  const result = openDraft(store, operationId, draft, now)
  const { value, revision } = loadRecorded(store, experimentId)
  const approval = { datasetExperimentId, by, at: now }
  saveRecorded(store, experimentId, revision, { ...value, approval })
  return result.ok ? [] : result.reasons
}
