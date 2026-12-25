import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeFolder,
  forgetOpeningFolders,
  openAttemptFolders,
  openFolders,
  takeResult
} from '../experiments/attempt-folders'
import {
  openRecordedFixture,
  person,
  statement,
  type RecordedFixture
} from '../experiments/recorded-experiment.fixture'
import { awaitedWork, checkId, checkProgress, searchFolders } from './check-attempts'
import { addDraft, draftingAttempt } from './imported-drafts'
import { searchFile, setup } from './manual-search.fixture'
import { addManualSearch, awaitedCheck, loadManualSearch, searchState } from './manual-search'
import { previewSearch, searchPorts, startSearch } from './search-opening'
import { advanceManualSearch, endSearch } from './search-steps'

const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']

let fixture: RecordedFixture
let searchId: string
beforeEach(async () => {
  fixture = await openRecordedFixture(FAMILIES)
  const { store } = fixture
  searchId = addManualSearch(store, { operationId: 'search-1', file: searchFile(), by: person })
  const { digest } = previewSearch(store, searchId, Date.now())
  startSearch(store, searchId, { shownDigest: digest, by: person }, Date.now())
  await makeAttempts()
  await advance()
})
afterEach(() => fixture.db.close())

async function makeAttempts() {
  const { store } = fixture
  const id = checkId(searchId, awaitedCheck(store, searchId) ?? '')
  while ((checkProgress(store, id)?.done ?? 0) < FAMILIES.length * 2) {
    await openAttemptFolders(store, id, Date.now() + 60_000, awaitedWork)
    for (const folder of openFolders(store, id)) {
      await fixture.solve(folder, 1)
      await takeResult(store, folder.workspaceId, statement(), person, awaitedWork)
    }
  }
}

const now = () => fixture.clock.time
function advance(read = now): Promise<void> {
  fixture.clock.time += 60_000
  const { store, clock } = fixture
  return advanceManualSearch((work) => work(store), store.projectKey, searchId, {
    now: read,
    deadline: clock.time + 30_000
  })
}

function bringDraft(): string {
  const { store } = fixture
  const attemptId = draftingAttempt(store, searchId)?.attemptId ?? ''
  addDraft(store, searchId, {
    attemptId,
    file: { format: 'quirky.search-draft', version: 1, name: 'Diff', artifact: setup('Diff.') },
    by: person
  })
  return attemptId
}

it('registers a draft once when the worker ends right after it, and then scores it', async () => {
  const { store } = fixture
  const { experiments } = store.datasets
  const attemptId = bringDraft()
  expect(experiments.list()).toHaveLength(1)
  const crash = advance(() => {
    if (experiments.list().length > 1) {
      throw new Error('worker_ended')
    }
    return now()
  })
  await expect(crash).rejects.toThrow('worker_ended')
  expect(experiments.list()).toHaveLength(2)

  // Longer than any request stays valid.
  fixture.clock.time += 3_600_000
  await advance()
  await advance()
  expect(experiments.list()).toHaveLength(2)
  await makeAttempts()
  await advance()
  expect(searchState(store, searchId)?.attempts[attemptId]).toMatchObject({
    state: 'scored',
    score: { nature: 'measured', evaluator: { kind: 'plugin' } }
  })
}, 60_000)

it('deletes a folder that a crash left half made, also when the search was stopped since', async () => {
  const { store, workspaces } = fixture
  const attemptId = bringDraft()
  await advance()
  const crash = () => {
    throw new Error('worker_ended')
  }
  const saving = vi.spyOn(store.records, 'saveState').mockImplementation(crash)
  const closing = vi.spyOn(workspaces, 'close').mockImplementation(async () => crash())
  await expect(
    openAttemptFolders(store, checkId(searchId, attemptId), Date.now() + 60_000, awaitedWork)
  ).rejects.toThrow('worker_ended')
  saving.mockRestore()
  closing.mockRestore()
  forgetOpeningFolders()
  expect(searchFolders(store, searchId)).toMatchObject([{ phase: 'opening' }])

  endSearch(store, searchId, 'cancelled', now())
  await advance()
  expect(searchFolders(store, searchId)).toEqual([])
}, 60_000)

it.each([
  [2_000_000, 'estimated'],
  [null, 'unavailable']
])(
  'charges a search for a folder that was closed without a result: %s',
  async (spentMicros, quality) => {
    const { store } = fixture
    const attemptId = bringDraft()
    await advance()
    const id = checkId(searchId, attemptId)
    await openAttemptFolders(store, id, Date.now() + 60_000, awaitedWork)
    const [folder] = openFolders(store, id)
    await closeFolder(store, folder.workspaceId, spentMicros)
    await makeAttempts()
    await advance()
    const made = FAMILIES.length * 2 * 250_000
    const { file } = loadManualSearch(store, searchId).value
    expect(
      await searchPorts(store, searchId, file).scorer.observe(`check:${attemptId}`)
    ).toMatchObject({
      cost: spentMicros === null ? null : { micros: made + spentMicros },
      quality
    })
  },
  60_000
)
