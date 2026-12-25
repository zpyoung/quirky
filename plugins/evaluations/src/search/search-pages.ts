import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { DatasetProblem } from '../dataset/case-store'
import { answer } from '../dataset/dataset-commands'
import { configurationDigest, type DecisionReason } from '../evidence/evidence-records'
import { shownFolders } from '../experiments/attempt-folder-pages'
import { openFolderCount } from '../experiments/attempt-folders'
import type { RecordedStore } from '../experiments/attempt-recording'
import { checkId, checkOf, checkProgress, checkWork, searchFolders } from './check-attempts'
import { draftingAttempt } from './imported-drafts'
import {
  artifactOf,
  awaitedCheck,
  candidateName,
  loadManualSearch,
  searchState,
  type ManualSearch
} from './manual-search'
import { DRAFT_TEMPLATE } from './search-file'
import { previewSearch } from './search-opening'
import { BASELINE_ATTEMPT_ID, type DevelopmentScore } from './search-score'
import type { SearchState } from './search-state'
import { searchProvenance, shortlistCandidates, shortlistDigest } from './shortlist'
import { workerBrief } from './worker-brief'

const ATTEMPTS_SHOWN = 50
const REASONS_SHOWN = 5
const SUBJECT_SHOWN = 200
const SETUP_SHOWN = 600

const jsonText = (value: unknown): string => JSON.stringify(value, null, 2)

function phaseOf(
  store: RecordedStore,
  searchId: string,
  { value, isOpen }: { value: ManualSearch; isOpen: boolean },
  isAwaitingAttempts: boolean
) {
  if (value.start === null) {
    return 'planned'
  }
  const state = searchState(store, searchId)
  if (state === null && !isOpen) {
    return 'refused'
  }
  if (state !== null && state.phase !== 'searching' && state.phase !== 'stopping') {
    return state.phase
  }
  if (isAwaitingAttempts) {
    return 'attempts'
  }
  const drafting = draftingAttempt(store, searchId)
  return drafting && !Object.hasOwn(value.drafts, drafting.attemptId) ? 'draft' : 'testing'
}

export function describeSearch(store: RecordedStore, searchId: string) {
  const loaded = loadManualSearch(store, searchId)
  const { value, createdAt } = loaded
  const awaited = awaitedCheck(store, searchId)
  const progress = awaited === null ? null : checkProgress(store, checkId(searchId, awaited))
  return {
    searchId,
    name: value.file.name,
    createdAt,
    drafts: Object.keys(value.drafts).length,
    folders: searchFolders(store, searchId).length,
    state: phaseOf(store, searchId, loaded, progress !== null && !progress.isReadyForTests),
    check:
      awaited === null || progress === null
        ? null
        : {
            attemptId: awaited,
            name: candidateName(value, awaited),
            isBaseline: awaited === BASELINE_ATTEMPT_ID,
            attempts: progress.attempts,
            done: progress.done,
            tested: progress.tested,
            folders: progress.folders,
            scoresWhatIsThere: progress.scoresWhatIsThere
          }
  }
}

/** A draft can break a rule in a thousand places. A few say enough, and each path can be long. */
const shownReasons = (reasons: readonly DecisionReason[]) => ({
  reasons: reasons.slice(0, REASONS_SHOWN).map(({ code, subject }) => ({
    code,
    subject: subject === null ? null : subject.slice(0, SUBJECT_SHOWN)
  })),
  moreReasons: Math.max(0, reasons.length - REASONS_SHOWN)
})

const shownScore = (score: DevelopmentScore | null) =>
  score && {
    constraints: score.result.constraints.map(({ id, status }) => ({ id, status })),
    measurements: Object.fromEntries(
      Object.entries(score.result.measurements).map(([id, { value, uncertainty, samples }]) => [
        id,
        { value, uncertainty, samples }
      ])
    )
  }

function progressOf(value: ManualSearch, state: SearchState) {
  if (value.start === null) {
    return null
  }
  const { objective } = value.start
  const { attempts, stopReason } = searchProvenance(objective, state)
  const numbered = attempts.map((attempt, index) => ({ ...attempt, number: index + 1 }))
  const nameOf = (digest: string): string => {
    const found = attempts.find(
      ({ candidate }) => candidate && configurationDigest(candidate.configuration) === digest
    )
    return found ? candidateName(value, found.attemptId) : digest
  }
  const candidates = state.shortlist?.candidates ?? shortlistCandidates(objective, state)
  return {
    stopReason,
    bestAttemptId: state.bestAttemptId,
    sinceProgress: state.attemptsSinceProgress,
    /** What people entered. Unknown amounts and the drafting aren't in it. */
    spentMicros: summarizeBudget(state.budget, state.searchId)?.spentMicros ?? null,
    baseline: shownScore(state.baselineScore),
    draftCount: attempts.length,
    drafts: numbered
      .filter(({ state: status }) => status !== 'reserved' && status !== 'cancelled')
      .toReversed()
      .slice(0, ATTEMPTS_SHOWN)
      .map(({ attemptId, number, state: status, standing, changes, reasons }) => ({
        attemptId,
        number,
        name: Object.hasOwn(value.drafts, attemptId) ? value.drafts[attemptId].name : null,
        state: status,
        standing,
        changes: changes.slice(0, REASONS_SHOWN).map(({ path }) => path.slice(0, SUBJECT_SHOWN)),
        moreChanges: Math.max(0, changes.length - REASONS_SHOWN),
        ...shownReasons(reasons),
        score: shownScore(state.attempts[attemptId].score)
      })),
    shortlist:
      state.phase === 'stopped' || state.phase === 'frozen'
        ? {
            digest: shortlistDigest(objective, state),
            names: candidates.map(({ configuration }) =>
              nameOf(configurationDigest(configuration))
            ),
            frozenAt: state.shortlist?.frozenAt ?? null
          }
        : null
  }
}

export async function readSearch(store: RecordedStore, searchId: string) {
  const { value } = loadManualSearch(store, searchId)
  const search = describeSearch(store, searchId)
  const state = searchState(store, searchId)
  const { baseline, ...file } = value.file
  const drafting = draftingAttempt(store, searchId)
  return {
    search,
    file: { ...file, baseline: { name: baseline.name } },
    start: value.start && {
      by: value.start.by.id,
      at: value.start.at,
      deadlineAt: value.start.objective.limits.deadlineAt
    },
    preview:
      value.start === null
        ? await answer(async () => previewSearch(store, searchId, Date.now()))
        : null,
    refusals: value.refusals,
    progress: state && progressOf(value, state),
    brief:
      state && drafting && value.start && search.state === 'draft'
        ? workerBrief(value.start.objective, state, drafting.attemptId)
        : null,
    foldersElsewhere: openFolderCount(store) - search.folders
  }
}

/** All that whoever drafts next may know. It holds nothing about cases outside the search. */
export function briefText(store: RecordedStore, searchId: string): string {
  const { value } = loadManualSearch(store, searchId)
  const state = searchState(store, searchId)
  const drafting = draftingAttempt(store, searchId)
  const brief =
    state && drafting && value.start
      ? workerBrief(value.start.objective, state, drafting.attemptId)
      : null
  if (!drafting || !brief) {
    throw new DatasetProblem('brief_replaced')
  }
  const { experiments } = store.datasets
  const parentId = drafting.parentAttemptId ?? BASELINE_ATTEMPT_ID
  const { datasetExperimentId } = value.checks[parentId]
  const [subject = ''] = experiments.get(datasetExperimentId).subjects
  const feedback = experiments.searchFeedback(datasetExperimentId, subject)
  const tested = new Set(feedback.tasks.map(({ taskId }) => taskId))
  return jsonText({
    question: value.file.question,
    brief,
    parent: { name: candidateName(value, parentId), artifact: artifactOf(store, value, parentId) },
    feedback,
    tasks: experiments.tasks(datasetExperimentId).filter(({ taskId }) => tested.has(taskId)),
    answerWith: DRAFT_TEMPLATE
  })
}

export function setupText(store: RecordedStore, searchId: string, attemptId: string): string {
  const artifact = artifactOf(store, loadManualSearch(store, searchId).value, attemptId)
  return typeof artifact === 'string' ? artifact : jsonText(artifact)
}

/** With the exact setups, and names that a plan for an experiment can give them. */
export function shortlistText(store: RecordedStore, searchId: string): string {
  const { value } = loadManualSearch(store, searchId)
  const shortlist = searchState(store, searchId)?.shortlist
  if (!shortlist) {
    throw new DatasetProblem('shortlist_not_frozen')
  }
  return jsonText({
    ...shortlist,
    candidates: shortlist.candidates.map(({ id, configuration }) => ({
      id,
      name: candidateName(value, id),
      definition: configuration.definition,
      artifact: artifactOf(store, value, id)
    }))
  })
}

export function readSearchFolders(store: RecordedStore, searchId: string) {
  const { value } = loadManualSearch(store, searchId)
  const search = describeSearch(store, searchId)
  const byCheck = Map.groupBy(searchFolders(store, searchId), ({ experimentId }) => experimentId)
  const names = new Set([
    ...(search.check ? [search.check.attemptId] : []),
    ...[...byCheck.keys()].map((id) => checkOf(id).attemptId)
  ])
  return {
    search,
    arms: [...names].map((attemptId) => {
      const setup = setupText(store, searchId, attemptId)
      return {
        id: attemptId,
        name: candidateName(value, attemptId),
        setup: setup.slice(0, SETUP_SHOWN),
        isWholeSetup: setup.length <= SETUP_SHOWN
      }
    }),
    environment: value.file.environment,
    providers: value.file.providers,
    folders: [...byCheck].flatMap(([id, folders]) => {
      const work = checkWork(store, id)
      return work ? shownFolders(store, work, folders) : []
    })
  }
}
