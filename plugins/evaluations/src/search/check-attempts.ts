import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  openFolders,
  type AttemptWork,
  type FindWork,
  type StoredFolder
} from '../experiments/attempt-folders'
import { recordedOrdinals, type RecordedStore } from '../experiments/attempt-recording'
import { evaluatorCases } from '../experiments/experiment-approval'
import { untestedWork } from '../experiments/hidden-test-scorer'
import { casesOf, type RecordedCase } from '../experiments/recorded-plan'
import { awaitedCheck, loadManualSearch, type ManualSearch } from './manual-search'
import type { SearchFile } from './search-file'

/** Names the attempts of one candidate, for its folders, recordings and hidden tests. */
export const checkId = (searchId: string, attemptId: string): string => `${searchId}:${attemptId}`

export function checkOf(id: string): { searchId: string; attemptId: string } {
  const [searchId = '', attemptId = ''] = id.split(':')
  return { searchId, attemptId }
}

/** In an order that says nothing about the cases. */
export function attemptsFor(
  { repetitions, seed }: SearchFile,
  id: string,
  cases: readonly RecordedCase[],
  subject: string
): AttemptWork['attempts'] {
  const { attemptId } = checkOf(id)
  return cases
    .flatMap(({ taskId }) =>
      Array.from({ length: repetitions }, (_, index) => ({ taskId, repeat: index + 1 }))
    )
    .map((attempt) => ({ ...attempt, place: canonicalDigest('attempt-order', [seed, attempt]) }))
    .toSorted((left, right) => (left.place < right.place ? -1 : 1))
    .map(({ taskId, repeat }, ordinal) => ({
      operationId: `${id}:${ordinal}`,
      ordinal,
      taskId,
      arm: attemptId,
      subject,
      repeat
    }))
}

export function checkCases(
  store: RecordedStore,
  { file, checks }: ManualSearch,
  attemptId: string
): RecordedCase[] {
  return casesOf(file, evaluatorCases(store, checks[attemptId].datasetExperimentId))
}

/** Null before the candidate is registered. */
export function checkWork(store: RecordedStore, id: string): AttemptWork | null {
  const { searchId, attemptId } = checkOf(id)
  const { value } = loadManualSearch(store, searchId)
  if (!Object.hasOwn(value.checks, attemptId)) {
    return null
  }
  const { datasetExperimentId } = value.checks[attemptId]
  const [subject = ''] = store.datasets.experiments.get(datasetExperimentId).subjects
  const cases = checkCases(store, value, attemptId)
  return { datasetExperimentId, attempts: attemptsFor(value.file, id, cases, subject) }
}

/** Only for the check that the search waits for. Results that come later would change nothing. */
export const awaitedWork: FindWork = (store, id, step) => {
  const { searchId, attemptId } = checkOf(id)
  const work = awaitedCheck(store, searchId) === attemptId ? checkWork(store, id) : null
  if (!work) {
    throw new DatasetProblem('check_ended')
  }
  const { checks } = loadManualSearch(store, searchId).value
  if (step === 'open' && checks[attemptId].scoresWhatIsThere) {
    throw new DatasetProblem('scoring_started')
  }
  return work
}

export const untestedChecks = (store: RecordedStore, id: string) => {
  const work = checkWork(store, id)
  return work ? untestedWork(store, id, work) : []
}

/** Of every check, because one that the search no longer waits for can still hold work. */
export const searchFolders = (store: RecordedStore, searchId: string): StoredFolder[] =>
  openFolders(store).filter(({ experimentId }) => checkOf(experimentId).searchId === searchId)

/** How far the attempts of one candidate are. */
export function checkProgress(store: RecordedStore, id: string) {
  const { searchId, attemptId } = checkOf(id)
  const work = checkWork(store, id)
  if (!work) {
    return null
  }
  const { scoresWhatIsThere } = loadManualSearch(store, searchId).value.checks[attemptId]
  const attempts = work.attempts.length
  const done = recordedOrdinals(store, id).size
  const untested = untestedWork(store, id, work).length
  const folders = openFolders(store, id)
  const isAwaited = folders.some(({ path, phase }) => path !== null || phase === 'opening')
  return {
    attempts,
    done,
    tested: done - untested,
    folders: folders.length,
    scoresWhatIsThere,
    /** Nobody works in a folder any more, and nobody will make another attempt. */
    isReadyForTests: !isAwaited && (done >= attempts || scoresWhatIsThere),
    /** Every attempt that was made has its result, or can never get one. */
    isTested: untested === 0
  }
}
