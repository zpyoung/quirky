import { summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { DatasetProblem } from '../dataset/case-store'
import { answer } from '../dataset/dataset-commands'
import {
  configurationDigest,
  type CandidateRef,
  type DecisionReason
} from '../evidence/evidence-records'
import { shownFolders } from '../experiments/attempt-folder-pages'
import { openFolderCount } from '../experiments/attempt-folders'
import type { RecordedStore } from '../experiments/attempt-recording'
import { checkId, checkOf, checkProgress, checkWork, searchFolders } from './check-attempts'
import { knownWithdrawal } from './frontier-store'
import { draftingAttempt } from './imported-drafts'
import {
  artifactOf,
  awaitedCheck,
  candidateName,
  loadManualSearch,
  searchState,
  type ManualSearch
} from './manual-search'
import { loadOptimizerBinding } from './optimizer-run'
import { DRAFT_TEMPLATE } from './search-file'
import { previewSearch } from './search-opening'
import { BASELINE_ATTEMPT_ID, type DevelopmentScore } from './search-score'
import type { SearchState } from './search-state'
import { searchProvenance, shortlistCandidates, shortlistDigest } from './shortlist'
import { searchSpend } from './search-spend'
import { workerBrief } from './worker-brief'

// Panel messages are capped at 64 KiB.
const DRAFT_PAGE = 20
const REASONS_SHOWN = 3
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

function optimizerStatus(store: RecordedStore, searchId: string) {
  const binding = loadOptimizerBinding(store, searchId)
  if (binding === null) {
    return null
  }
  const { policy } = searchState(store, searchId) ?? { policy: null }
  const isApplied =
    policy !== null &&
    policy.models.length === 1 &&
    policy.models[0] === binding.model &&
    policy.draftBound.costMicros === binding.costMicros &&
    policy.draftBound.activeMs === binding.activeMs
  return {
    state: binding.state,
    agent: binding.agent,
    model: binding.model,
    costMicros: binding.costMicros,
    activeMs: binding.activeMs,
    isApplied
  }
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
    optimizer: optimizerStatus(store, searchId),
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

const shownPaths = (paths: readonly string[]) => paths.map((path) => path.slice(0, SUBJECT_SHOWN))

/** A draft can break a rule in a thousand places. A few say enough, and each path can be long. */
const shownReasons = (value: ManualSearch, reasons: readonly DecisionReason[]) => ({
  reasons: reasons.slice(0, REASONS_SHOWN).map(({ code, subject }) => ({
    code,
    subject:
      subject !== null && (subject === BASELINE_ATTEMPT_ID || Object.hasOwn(value.drafts, subject))
        ? candidateName(value, subject)
        : (subject?.slice(0, SUBJECT_SHOWN) ?? null)
  })),
  moreReasons: Math.max(0, reasons.length - REASONS_SHOWN)
})

const shownScore = (score: DevelopmentScore | null) =>
  score && {
    measurements: Object.fromEntries(
      Object.entries(score.result.measurements).map(([id, { value, uncertainty, samples }]) => [
        id,
        { value, uncertainty, samples }
      ])
    )
  }

function progressOf(store: RecordedStore, value: ManualSearch, state: SearchState, offset: number) {
  if (value.start === null) {
    return null
  }
  const { objective } = value.start
  const withdrawalOf = ({ configuration }: CandidateRef) =>
    knownWithdrawal(store.records, store.projectKey, {
      basis: { dataset: objective.dataset, providers: objective.protectedInputs.providers },
      result: { configurationDigest: configurationDigest(configuration) }
    })
  const { attempts, stopReason } = searchProvenance(objective, state)
  const numbered = attempts.map((attempt, index) => ({
    ...attempt,
    number: index + 1,
    name: Object.hasOwn(value.drafts, attempt.attemptId)
      ? value.drafts[attempt.attemptId].name
      : null,
    score: shownScore(state.attempts[attempt.attemptId].score)
  }))
  const best = numbered.find(({ attemptId }) => attemptId === state.bestAttemptId)
  const sent = numbered.filter(
    ({ state: status }) => status !== 'reserved' && status !== 'cancelled'
  )
  const candidates = state.shortlist?.candidates ?? shortlistCandidates(objective, state)
  return {
    stopReason,
    best: best ? { name: best.name, number: best.number, score: best.score } : null,
    sinceProgress: state.attemptsSinceProgress,
    /** What people entered. Unknown amounts and the drafting aren't in it. */
    spentMicros: summarizeBudget(state.budget, state.searchId)?.spentMicros ?? null,
    spend: searchSpend(state),
    baseline: shownScore(state.baselineScore),
    offset,
    pageSize: DRAFT_PAGE,
    draftCount: sent.length,
    drafts: sent
      .toReversed()
      .slice(offset, offset + DRAFT_PAGE)
      .map(({ attemptId, number, name, state: status, candidate, score, ...draft }) => ({
        attemptId,
        number,
        name,
        state: status,
        standing: draft.standing,
        withdrawal: candidate && withdrawalOf(candidate),
        changes: shownPaths(draft.changes.slice(0, REASONS_SHOWN).map(({ path }) => path)),
        moreChanges: Math.max(0, draft.changes.length - REASONS_SHOWN),
        ...shownReasons(value, draft.reasons),
        score
      })),
    shortlist:
      state.phase === 'stopped' || state.phase === 'frozen'
        ? {
            digest: shortlistDigest(objective, state),
            names: candidates.map(({ id }) => candidateName(value, id)),
            withdrawals: candidates.map(withdrawalOf),
            frozenAt: state.shortlist?.frozenAt ?? null
          }
        : null
  }
}

export async function readSearch(store: RecordedStore, searchId: string, offset: number) {
  const { value } = loadManualSearch(store, searchId)
  const search = describeSearch(store, searchId)
  const state = searchState(store, searchId)
  const { baseline, allowedChanges, protectedPaths, ...file } = value.file
  const drafting = draftingAttempt(store, searchId)
  const proposalId = value.start?.objective.proposalId ?? searchId
  return {
    search,
    /** The proposal under Improvements that started it. Null for a search from a file. */
    proposalId: proposalId === searchId ? null : proposalId,
    file: {
      ...file,
      baseline: { name: baseline.name },
      mayChange: shownPaths(allowedChanges.map(({ path }) => path)),
      mayNotChange: shownPaths(protectedPaths)
    },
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
    progress: state && progressOf(store, value, state, offset),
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
