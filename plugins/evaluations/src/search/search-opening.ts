import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason,
  type RevisionRef
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import type { RecordedStore } from '../experiments/attempt-recording'
import { evaluatorCases } from '../experiments/experiment-approval'
import { casesOf, unjudgeable, type RecordedCase } from '../experiments/recorded-plan'
import { DAY_MS } from '../overview/run-overview'
import { rolledBack } from '../records/rolled-back'
import { attemptsFor, checkId, checkWork } from './check-attempts'
import { developmentScore } from './development-score'
import { developmentScorer, finishedCheck } from './development-scorer'
import { importedDrafts } from './imported-drafts'
import { loadOptimizerBinding, optimizerWorkerForSearch } from './optimizer-run'
import {
  addManualSearch,
  loadManualSearch,
  refuseSearch,
  saveManualSearch,
  startedSearch,
  type ManualSearch
} from './manual-search'
import {
  baselineSubject,
  digestArtifactOf,
  searchObjective,
  searchPolicy,
  type SearchFile
} from './search-file'
import type { SearchPorts } from './search-ports'
import { searchKey } from './search-run'
import { createSearch } from './search-runner'
import { BASELINE_ATTEMPT_ID, type DevelopmentScore } from './search-score'

/** What the person who starts it has to see, because the goal can't change afterwards. */
export type SearchPreview = {
  /** Start with this. It covers the file and the cases that it will run on. */
  digest: string
  cases: number
  families: number
  /** For the baseline, and again for every draft. */
  attempts: number
  /** Any reason here refuses the file. */
  reasons: DecisionReason[]
}

export function searchPorts(
  store: RecordedStore,
  searchId: string,
  file: SearchFile,
  context?: Pick<Context, 'sessions' | 'workspaces' | 'contracts'>
): SearchPorts {
  const optimizer =
    context?.sessions && context.workspaces && context.contracts
      ? optimizerWorkerForSearch(store, searchId, file, context)
      : null
  return {
    worker: optimizer ?? importedDrafts(store, searchId),
    scorer: developmentScorer(store, searchId),
    digestArtifact: digestArtifactOf(file)
  }
}

/** A search before it starts. `toObjective` fixes its goal for the cases that are frozen then. */
export type PlannedSearch = Pick<ManualSearch, 'operationId' | 'file'> & {
  toObjective(dataset: RevisionRef): SearchObjective
}

/** What a person planned without a proposal, as if it started at `at`. */
function plannedAlone(store: RecordedStore, searchId: string, at: number): PlannedSearch {
  const { projectKey } = store
  const { operationId, file } = loadManualSearch(store, searchId).value
  return {
    operationId,
    file,
    toObjective: (dataset) =>
      searchObjective(file, {
        id: searchId,
        proposalId: searchId,
        projectKey,
        dataset,
        deadlineAt: at + file.limits.days * DAY_MS
      })
  }
}

/** Call it in a transaction: it registers the baseline, which can't be taken back on its own. */
function registerBaseline(store: RecordedStore, { file, toObjective }: PlannedSearch) {
  const { partitions, experiments } = store.datasets
  const [freeze] = partitions.list()
  if (!freeze) {
    throw new DatasetProblem('no_freeze')
  }
  const { experimentId } = experiments.register(freeze.freezeId, 'search', [baselineSubject(file)])
  const dataset = experiments.dataset(experimentId)
  const cases = casesOf(file, evaluatorCases(store, experimentId))
  return {
    datasetExperimentId: experimentId,
    cases,
    objective: toObjective(dataset),
    digest: canonicalDigest('manual-search', [
      file,
      dataset,
      cases.map(({ inputDigest }) => inputDigest).toSorted()
    ])
  }
}

/** The best that any setup could get. When even this can't be judged, no draft ever could. */
function perfectScore(
  file: SearchFile,
  objective: SearchObjective,
  searchId: string,
  cases: readonly RecordedCase[],
  at: number
): DevelopmentScore {
  const id = checkId(searchId, BASELINE_ATTEMPT_ID)
  const about = new Map(cases.map((item) => [item.taskId, item]))
  return developmentScore(
    file,
    objective,
    {
      attemptId: BASELINE_ATTEMPT_ID,
      candidateDigest: configurationDigest(objective.baseline.configuration),
      evidenceId: 'preview',
      at
    },
    attemptsFor(file, id, cases, '').flatMap(({ taskId, operationId }) => {
      const item = about.get(taskId)
      return item
        ? [
            {
              about: item,
              recording: {
                ended: 'answered',
                durationMs: 0,
                spend: { currency: 'USD', micros: 0 },
                isNewSession: true,
                environment: file.environment,
                providers: file.providers,
                repair: null,
                input: item.inputDigest,
                operationId,
                change: null,
                by: file.author,
                at
              },
              tests: { outcome: 'passed', failedChecks: [] }
            }
          ]
        : []
    })
  )
}

/** The frozen policy of a new search. An enabled optimizer approval pins its model and draft caps. */
function policyFor(store: RecordedStore, searchId: string, file: SearchFile, attempts: number) {
  const policy = searchPolicy(file, attempts)
  const binding = loadOptimizerBinding(store, searchId)
  return binding?.state === 'enabled'
    ? {
        ...policy,
        models: [binding.model],
        draftBound: { costMicros: binding.costMicros, activeMs: binding.activeMs }
      }
    : policy
}

const open = (
  store: RecordedStore,
  searchId: string,
  { operationId, file }: Pick<ManualSearch, 'operationId' | 'file'>,
  objective: SearchObjective,
  attempts: number,
  baselineScore: DevelopmentScore,
  now: number
) =>
  createSearch(
    store.records,
    searchPorts(store, searchId, file),
    {
      projectKey: store.projectKey,
      operationId,
      objective,
      baselineArtifact: file.baseline.artifact,
      policy: policyFor(store, searchId, file, attempts),
      baselineScore
    },
    now
  )

/** Opens the search as if the baseline were perfect, and takes it back. */
export function previewPlanned(
  store: RecordedStore,
  planned: PlannedSearch,
  now: number
): SearchPreview {
  const { operationId, file } = planned
  const { stateId: searchId } = searchKey(store.projectKey, operationId)
  return rolledBack(store.records, () => {
    const { cases, objective, digest } = registerBaseline(store, planned)
    const attempts = cases.length * file.repetitions
    const problems = (): DecisionReason[] => {
      const score = perfectScore(file, objective, searchId, cases, now)
      const opened = open(store, searchId, planned, objective, attempts, score, now)
      return [...unjudgeable(file, cases), ...(opened.ok ? [] : opened.reasons)]
    }
    return {
      digest,
      cases: cases.length,
      families: new Set(cases.map(({ family }) => family)).size,
      attempts,
      reasons: cases.length === 0 ? [decisionReason('no_matching_cases')] : problems()
    }
  })
}

export const previewSearch = (store: RecordedStore, searchId: string, now: number): SearchPreview =>
  previewPlanned(store, plannedAlone(store, searchId, now), now)

/** Call it in a transaction, after a preview without reasons. */
function saveStart(
  store: RecordedStore,
  searchId: string,
  { objective, datasetExperimentId }: ReturnType<typeof registerBaseline>,
  { by, at }: { by: Actor; at: number }
): void {
  saveManualSearch(store, searchId, (current) => ({
    ...current,
    start: { objective, by, at },
    checks: {
      [BASELINE_ATTEMPT_ID]: { datasetExperimentId, scoresWhatIsThere: false, at }
    }
  }))
}

/** Fixes the goal and the cases before any result exists. A repeat finds the search started. */
export function startSearch(
  store: RecordedStore,
  searchId: string,
  { shownDigest, by }: { shownDigest: string; by: Actor },
  now: number
): void {
  if (loadManualSearch(store, searchId).value.start !== null) {
    return
  }
  if (previewSearch(store, searchId, now).reasons.length > 0) {
    throw new DatasetProblem('search_refused')
  }
  store.records.transaction(() => {
    if (loadManualSearch(store, searchId).value.start !== null) {
      return
    }
    const registered = registerBaseline(store, plannedAlone(store, searchId, now))
    if (registered.digest !== shownDigest) {
      throw new DatasetProblem('search_file_changed')
    }
    saveStart(store, searchId, registered, { by, at: now })
  })
}

/** Adds a search and starts it at once, for a goal that a person has already approved. */
export function openPlanned(
  store: RecordedStore,
  planned: PlannedSearch,
  by: Actor,
  now: number
): string {
  return store.records.transaction(() => {
    const searchId = addManualSearch(store, { ...planned, by })
    saveStart(store, searchId, registerBaseline(store, planned), { by, at: now })
    return searchId
  })
}

/** False while the baseline has no score yet, and when that score can't carry a search. */
export function openWithBaseline(store: RecordedStore, searchId: string, now: number): boolean {
  const { value } = startedSearch(store, searchId)
  const { objective } = value.start
  const work = checkWork(store, checkId(searchId, BASELINE_ATTEMPT_ID))
  const finished = finishedCheck(store, searchId, BASELINE_ATTEMPT_ID, objective)
  if (!finished || !work) {
    return false
  }
  const opened = open(store, searchId, value, objective, work.attempts.length, finished.score, now)
  if (!opened.ok) {
    refuseSearch(store, searchId, opened.reasons)
  }
  return opened.ok
}
