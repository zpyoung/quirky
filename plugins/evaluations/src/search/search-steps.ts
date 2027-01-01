import type { Context } from '@quirky/plugin-sdk'
import { decisionReason } from '../evidence/evidence-records'
import { closeFolder, openFolders, removeUnfinished } from '../experiments/attempt-folders'
import type { RecordedStore } from '../experiments/attempt-recording'
import { stepOver, type StepClock } from '../experiments/experiment-steps'
import { runHiddenTestsOf, type OpenStore } from '../experiments/hidden-test-scorer'
import type { BackgroundStep } from '../section-commands'
import { waitForWork } from '../wait-for-work'
import { checkId, checkProgress, searchFolders, untestedChecks } from './check-attempts'
import { lookNow } from './imported-drafts'
import {
  awaitedCheck,
  haveCasesChanged,
  loadManualSearch,
  MANUAL_SEARCH,
  refuseSearch,
  saveManualSearch,
  searchState,
  startedSearch
} from './manual-search'
import {
  loadOptimizerBinding,
  openOptimizerRows,
  OPTIMIZER_DRAFT,
  reconcileOptimizerDraft,
  reconcileOptimizerScopes,
  removeOptimizerBinding
} from './optimizer-run'
import { openWithBaseline, searchPorts } from './search-opening'
import { searchKeyOf } from './search-run'
import { advanceSearch, cancelSearch, dropShortlist } from './search-runner'
import type { CancelReason } from './search-state'

/** One pass at a time for each search, whether the panel or the job asks. */
const advancing = new Map<string, Promise<void>>()

/** Nothing new starts after this. Folders stay, because they can hold work. */
export function endSearch(
  store: RecordedStore,
  searchId: string,
  reason: CancelReason,
  now: number
): void {
  if (searchState(store, searchId) === null) {
    refuseSearch(store, searchId, [decisionReason(reason, searchId)])
    return
  }
  const { file } = loadManualSearch(store, searchId).value
  const key = searchKeyOf(store.projectKey, searchId)
  cancelSearch(store.records, searchPorts(store, searchId, file), key, reason, now)
}

/** For a search that nobody wants any more, not even the shortlist that it may have found. */
export function abandonSearch(store: RecordedStore, searchId: string, now: number): void {
  endSearch(store, searchId, 'cancelled', now)
  if (searchState(store, searchId) !== null) {
    const { file } = loadManualSearch(store, searchId).value
    const key = searchKeyOf(store.projectKey, searchId)
    dropShortlist(store.records, searchPorts(store, searchId, file), key, now)
  }
}

/** False while someone may still work, or the tests outlast this pass. */
async function settleCheck(
  store: RecordedStore,
  id: string,
  startTests: (id: string) => Promise<void>,
  clock: StepClock
): Promise<boolean> {
  if (!checkProgress(store, id)?.isReadyForTests) {
    return false
  }
  for (const { workspaceId } of openFolders(store, id)) {
    // Its directory is gone already, but the record alone would keep every test waiting.
    await closeFolder(store, workspaceId)
  }
  if (!checkProgress(store, id)?.isTested) {
    await waitForWork(startTests(id), Math.max(0, clock.deadline - clock.now()))
  }
  return checkProgress(store, id)?.isTested === true
}

type HostContext = Pick<Context, 'sessions' | 'workspaces' | 'contracts'>

async function pass(
  store: RecordedStore,
  searchId: string,
  startTests: (id: string) => Promise<void>,
  clock: StepClock,
  context?: HostContext
): Promise<void> {
  const { datasets, records, projectKey } = store
  await datasets.workspaces.closeEndedAttempts()
  // Also after a stop: nobody sees a half-made folder, and it would hold back every hidden test.
  for (const id of new Set(searchFolders(store, searchId).map((folder) => folder.experimentId))) {
    await removeUnfinished(store, id)
  }
  if (context) {
    await reconcileOptimizerScopes(store, searchId, context)
  }
  const { isOpen, value } = loadManualSearch(store, searchId)
  if (!isOpen || value.start === null) {
    return
  }
  const phase = searchState(store, searchId)?.phase
  if (
    (phase === undefined || phase === 'searching' || phase === 'stopping') &&
    haveCasesChanged(store, startedSearch(store, searchId).value)
  ) {
    endSearch(store, searchId, 'cases_changed', clock.now())
  }
  const awaited = awaitedCheck(store, searchId)
  if (
    awaited !== null &&
    (await settleCheck(store, checkId(searchId, awaited), startTests, clock))
  ) {
    records.transaction(() => lookNow(store, searchId, awaited))
  }
  if (searchState(store, searchId) === null && !openWithBaseline(store, searchId, clock.now())) {
    return
  }
  const key = searchKeyOf(projectKey, searchId)
  const ports = searchPorts(store, searchId, value.file, context)
  if ((await advanceSearch(records, ports, key, clock)) === 'closed') {
    records.transaction(() => {
      if (loadManualSearch(store, searchId).isOpen) {
        saveManualSearch(store, searchId, (current) => current, false)
      }
    })
  }
  // A disabling approval goes away once its drafts have drained: manual drafting resumes.
  const binding = loadOptimizerBinding(store, searchId)
  if (binding?.state === 'disabling' && openOptimizerRows(store, searchId).length === 0) {
    removeOptimizerBinding(store, searchId)
  }
}

/** Everything is saved before it is acted on, so a crash only makes the next pass look again. */
export function advanceManualSearch(
  openStore: OpenStore,
  projectKey: string,
  searchId: string,
  clock: StepClock,
  context?: HostContext
): Promise<void> {
  const key = JSON.stringify([projectKey, searchId])
  const known = advancing.get(key)
  if (known) {
    return known
  }
  const startTests = (id: string) => runHiddenTestsOf(openStore, projectKey, id, untestedChecks)
  const work = openStore((store) => pass(store, searchId, startTests, clock, context)).finally(
    () => {
      if (advancing.get(key) === work) {
        advancing.delete(key)
      }
    }
  )
  advancing.set(key, work)
  return work
}

const advanceSearches = stepOver(MANUAL_SEARCH, advanceManualSearch, 'a search')
/** Also those of an ended search, because nobody sees them. */
const closeOptimizerFolders = stepOver(
  OPTIMIZER_DRAFT,
  (openStore, _projectKey, draftId, _clock, context) =>
    openStore((store) => reconcileOptimizerDraft(store, draftId, context)),
  'an optimizer folder'
)

export const searchSteps: BackgroundStep = {
  async run(...input) {
    await advanceSearches(...input)
    await closeOptimizerFolders(...input)
  },
  reset() {
    advancing.clear()
  }
}
