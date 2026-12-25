import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import type { RecordedStore } from '../experiments/attempt-recording'
import { evaluatorCases } from '../experiments/experiment-approval'
import { casesOf, unjudgeable, type RecordedCase } from '../experiments/recorded-plan'
import { attemptsFor, checkId, checkWork } from './check-attempts'
import { developmentScore } from './development-score'
import { developmentScorer, finishedCheck } from './development-scorer'
import { importedDrafts } from './imported-drafts'
import {
  loadManualSearch,
  refuseSearch,
  saveManualSearch,
  startedSearch,
  type ManualSearch
} from './manual-search'
import {
  baselineSubject,
  digestArtifact,
  searchObjective,
  searchPolicy,
  type SearchFile
} from './search-file'
import type { SearchPorts } from './search-ports'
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

export function searchPorts(store: RecordedStore, searchId: string): SearchPorts {
  return {
    worker: importedDrafts(store, searchId),
    scorer: developmentScorer(store, searchId),
    digestArtifact
  }
}

/** Call it in a transaction: it registers the baseline, which can't be taken back on its own. */
function registerBaseline(store: RecordedStore, searchId: string, file: SearchFile, at: number) {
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
    objective: searchObjective(file, {
      searchId,
      projectKey: store.projectKey,
      dataset,
      startedAt: at
    }),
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
  cases: readonly RecordedCase[],
  at: number
): DevelopmentScore {
  const id = checkId(objective.id, BASELINE_ATTEMPT_ID)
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

const open = (
  store: RecordedStore,
  { operationId, file }: Pick<ManualSearch, 'operationId' | 'file'>,
  objective: SearchObjective,
  attempts: number,
  baselineScore: DevelopmentScore,
  now: number
) =>
  createSearch(
    store.records,
    searchPorts(store, objective.id),
    {
      projectKey: store.projectKey,
      operationId,
      objective,
      baselineArtifact: file.baseline.artifact,
      policy: searchPolicy(file, attempts),
      baselineScore
    },
    now
  )

class OnlyLooking extends Error {}

/** Opens the search as if the baseline were perfect, and takes it back. */
export function previewSearch(store: RecordedStore, searchId: string, now: number): SearchPreview {
  const { value } = loadManualSearch(store, searchId)
  const { file } = value
  let seen: SearchPreview | null = null
  try {
    store.records.transaction(() => {
      const { cases, objective, digest } = registerBaseline(store, searchId, file, now)
      const attempts = cases.length * file.repetitions
      const problems = (): DecisionReason[] => {
        const opened = open(
          store,
          value,
          objective,
          attempts,
          perfectScore(file, objective, cases, now),
          now
        )
        return [...unjudgeable(file, cases), ...(opened.ok ? [] : opened.reasons)]
      }
      seen = {
        digest,
        cases: cases.length,
        families: new Set(cases.map(({ family }) => family)).size,
        attempts,
        reasons: cases.length === 0 ? [decisionReason('no_matching_cases')] : problems()
      }
      throw new OnlyLooking()
    })
  } catch (error) {
    if (!(error instanceof OnlyLooking)) {
      throw error
    }
  }
  if (seen === null) {
    throw new Error('search_not_read')
  }
  return seen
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
    const { value } = loadManualSearch(store, searchId)
    if (value.start !== null) {
      return
    }
    const { digest, objective, datasetExperimentId } = registerBaseline(
      store,
      searchId,
      value.file,
      now
    )
    if (digest !== shownDigest) {
      throw new DatasetProblem('search_file_changed')
    }
    saveManualSearch(store, searchId, (current) => ({
      ...current,
      start: { objective, by, at: now },
      checks: {
        [BASELINE_ATTEMPT_ID]: { datasetExperimentId, scoresWhatIsThere: false, at: now }
      }
    }))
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
  const opened = open(store, value, objective, work.attempts.length, finished.score, now)
  if (!opened.ok) {
    refuseSearch(store, searchId, opened.reasons)
  }
  return opened.ok
}
