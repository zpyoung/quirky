import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { frontierRulesSchema, type FrontierRules } from '../search/frontier-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import {
  loadRecorded,
  recordedKey,
  saveRecorded,
  type RecordedExperiment,
  type RecordedStore
} from './attempt-recording'
import { experimentKey, openRun } from './experiment-run'
import type { FrozenPlan } from './experiment-plan'
import { openExperiment } from './experiment-runner'
import {
  armConfiguration,
  casesOf,
  experimentDraft,
  unjudgeable,
  type RecordedArm,
  type RecordedCase,
  type RecordedPlan
} from './recorded-plan'

const FRONTIER_RULES = 'frontier-rules'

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
type OpenedPlan = PlanPreview & { frozen: FrozenPlan | null; datasetExperimentId: string }

export const subjectOf = (arm: RecordedArm): string => configurationDigest(armConfiguration(arm))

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

/** Reused by every later plan with the same conditions, so that their results share a frontier. */
export function frontierRulesOf(
  records: EvaluationRecords,
  { plan }: FrozenPlan,
  now: number
): FrontierRules {
  const { basis, nature, metrics, constraints, minimumEvidence } = plan
  const shared = {
    basis,
    nature,
    metrics: metrics.map(({ definition }) => definition),
    constraints,
    minimumUnits: minimumEvidence.units
  }
  const id = `recorded-${canonicalDigest(FRONTIER_RULES, shared).slice(0, 40)}`
  const key = { projectKey: basis.cohort.projectKey, kind: FRONTIER_RULES, stateId: id }
  const rules: FrontierRules = {
    version: 1,
    id,
    ...shared,
    uncertainty: 'supported-only',
    fixedAt: now
  }
  records.openState(key, { documentDigest: null, state: rules, at: now })
  return frontierRulesSchema.parse(records.state(key)?.state)
}

/** Call it in a transaction: it registers the cases, which can't be taken back on its own. */
function openPlan(
  { datasets, records, projectKey }: RecordedStore,
  { file, operationId }: RecordedExperiment,
  now: number
): OpenedPlan {
  const { partitions, experiments } = datasets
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
  const cases = casesOf(
    file,
    evaluatorCases({ datasets, records, projectKey }, datasetExperimentId)
  )
  const draft = experimentDraft(file, projectKey, dataset, cases)
  const result = openExperiment(
    records,
    { nature: 'measured', enforcesLimits: false },
    { projectKey, operationId, draft },
    now
  )
  const opened = result.ok ? openRun(records, result.key) : null
  const frozen = opened?.run.frozen ?? null
  if (frozen) {
    frontierRulesOf(records, frozen, now)
  }
  return {
    digest: planDigest(file, dataset, cases),
    cases: cases.length,
    families: new Set(cases.map(({ family }) => family)).size,
    attempts: cases.length * file.repetitions * (1 + file.candidates.length),
    reasons:
      cases.length === 0
        ? [decisionReason('no_matching_cases')]
        : [...unjudgeable(file, cases), ...(result.ok ? [] : result.reasons)],
    advisories: frozen?.advisories ?? [],
    frozen,
    datasetExperimentId
  }
}

function planDigest(file: RecordedPlan, dataset: unknown, cases: readonly RecordedCase[]): string {
  return canonicalDigest('recorded-plan', [
    file,
    dataset,
    cases.map(({ inputDigest }) => inputDigest).toSorted()
  ])
}

class OnlyLooking extends Error {}

/** Opens the plan and takes it back, so it shows exactly what an approval would do now. */
export function previewPlan(
  store: RecordedStore,
  recorded: RecordedExperiment,
  now: number
): PlanPreview {
  let seen: PlanPreview | null = null
  try {
    store.records.transaction(() => {
      const {
        frozen: _frozen,
        datasetExperimentId: _id,
        ...preview
      } = openPlan(store, recorded, now)
      seen = preview
      throw new OnlyLooking()
    })
  } catch (error) {
    if (!(error instanceof OnlyLooking)) {
      throw error
    }
  }
  if (seen === null) {
    throw new Error('plan_not_read')
  }
  return seen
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
