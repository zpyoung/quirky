import { configurationDigest, decisionReason } from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'
import { sumOrNull } from '../evidence/unit-range'
import { spentWithoutResult } from '../experiments/attempt-folders'
import { loadRecording, type RecordedStore } from '../experiments/attempt-recording'
import { testedAs, testResults } from '../experiments/hidden-test-scorer'
import { checkCases, checkId, checkProgress, checkWork } from './check-attempts'
import { developmentScore, type JudgedAttempt } from './development-score'
import { awaitedCheck, haveCasesChanged, saveManualSearch, startedSearch } from './manual-search'
import type { SearchPorts } from './search-ports'
import { searchKeyOf } from './search-run'
import type { DevelopmentScore } from './search-score'

const PREFIX = 'check:'

/**
 * Registers a candidate with the newest freeze and saves that with the search, so a crash leaves
 * both or neither. It may retire validation and final test cases that have results.
 */
function registerCheck(
  store: RecordedStore,
  searchId: string,
  attemptId: string,
  subject: string
): void {
  const { experiments, partitions } = store.datasets
  store.records.transaction(() => {
    const { value } = startedSearch(store, searchId)
    if (Object.hasOwn(value.checks, attemptId)) {
      return
    }
    if (haveCasesChanged(store, value)) {
      throw new Error('cases_changed')
    }
    const [freeze] = partitions.list()
    const { experimentId } = experiments.register(freeze.freezeId, 'search', [subject])
    saveManualSearch(store, searchId, (current) => ({
      ...current,
      checks: {
        ...current.checks,
        [attemptId]: {
          datasetExperimentId: experimentId,
          scoresWhatIsThere: false,
          at: Date.now()
        }
      }
    }))
  })
}

/** Null while attempts or their hidden tests are missing. */
export function finishedCheck(
  store: RecordedStore,
  searchId: string,
  attemptId: string,
  objective: SearchObjective
): { score: DevelopmentScore; costMicros: number | null } | null {
  const id = checkId(searchId, attemptId)
  const work = checkWork(store, id)
  const progress = checkProgress(store, id)
  if (!work || !progress?.isReadyForTests || !progress.isTested) {
    return null
  }
  const { value } = startedSearch(store, searchId)
  const cases = new Map(checkCases(store, value, attemptId).map((item) => [item.taskId, item]))
  const results = testResults(store, work.datasetExperimentId)
  const attempts = work.attempts.flatMap(
    ({ ordinal, taskId, subject, repeat }): JudgedAttempt[] => {
      const about = cases.get(taskId)
      const recording = loadRecording(store, id, ordinal)
      const tests = results.get(testedAs(taskId, subject, repeat)) ?? null
      return about ? [{ about, recording, tests }] : []
    }
  )
  const [subject = ''] = store.datasets.experiments.get(work.datasetExperimentId).subjects
  // The same results always give the same score, so a repeat after a crash is no conflict.
  const at = Math.max(
    value.checks[attemptId].at,
    ...attempts.map(({ recording }) => recording?.at ?? 0),
    ...[...results.values()].map((result) => result.at)
  )
  return {
    score: developmentScore(
      value.file,
      objective,
      { attemptId, candidateDigest: subject, evidenceId: `development-tests:${id}`, at },
      attempts
    ),
    costMicros: sumOrNull([
      ...attempts.map(({ recording }) => recording?.spend?.micros ?? null),
      spentWithoutResult(store, id)
    ])
  }
}

/** Runs no agent: people make the attempts in folders, and Quirky's hidden tests judge them. */
export function developmentScorer(store: RecordedStore, searchId: string): SearchPorts['scorer'] {
  return {
    nature: 'measured',
    enforcesLimits: false,
    isAvailable: async () => true,
    start: async ({ attemptId, candidate, expiresAt }) => {
      const { checks } = startedSearch(store, searchId).value
      if (!Object.hasOwn(checks, attemptId) && Date.now() > expiresAt) {
        return {
          status: 'not-started',
          reason: decisionReason('check_expired', attemptId),
          isUnavailable: false
        }
      }
      registerCheck(store, searchId, attemptId, configurationDigest(candidate.configuration))
      return { status: 'started', reference: `${PREFIX}${attemptId}` }
    },
    find: async (operationId) => {
      const send = store.records
        .sends(searchKeyOf(store.projectKey, searchId))
        .find((row) => row.operationId === operationId)
      const { checks } = startedSearch(store, searchId).value
      return send && Object.hasOwn(checks, send.subjectId)
        ? { status: 'started', reference: `${PREFIX}${send.subjectId}` }
        : { status: 'missing' }
    },
    observe: async (reference) => {
      const attemptId = reference.slice(PREFIX.length)
      const { checks, start } = startedSearch(store, searchId).value
      const finished = finishedCheck(store, searchId, attemptId, start.objective)
      if (!finished && awaitedCheck(store, searchId) === attemptId) {
        return { status: 'running', startedAt: checks[attemptId].at, cost: null }
      }
      const costMicros = finished?.costMicros ?? null
      return {
        status: 'ended',
        cost: costMicros === null ? null : { currency: 'USD', micros: costMicros },
        quality: costMicros === null ? 'unavailable' : 'estimated',
        activeMs: null,
        isFinal: true,
        output: finished && { score: finished.score }
      }
    },
    stop: async () => ({ ended: true })
  }
}
