// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { searchFile } from '../search/manual-search.fixture'
import type { readSearch } from '../search/search-pages'
import { decisionReasons } from './decision-reasons.js'
import { experimentsPanel } from './experiments-panel.js'
import { runValues } from './run-values.js'
import runTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import reasonTexts from './translations-reasons.json'
import searchTexts from './translations-searches.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const messages = new Map(
  Object.entries({
    ...runTexts.en,
    ...reasonTexts.en,
    ...experimentTexts.en,
    ...frontierTexts.en,
    ...searchTexts.en
  })
)
const t = (key: string, values: Record<string, unknown> = {}) =>
  (messages.get(key) ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const has = (key: string) => messages.has(key)

/** What the worker answers. A type only, because its code needs a database. */
type Page = Awaited<ReturnType<typeof readSearch>>
type Progress = NonNullable<Page['progress']>

const { allowedChanges, protectedPaths, baseline, ...rest } = searchFile()
const file: Page['file'] = {
  ...rest,
  baseline: { name: baseline.name },
  mayChange: allowedChanges.map(({ path }) => path),
  mayNotChange: protectedPaths
}
const score = (cost: number) => ({
  measurements: {
    'hidden-tests-passed': { value: 1, uncertainty: { low: 0.75, high: 1 }, samples: 8 },
    cost: { value: cost, uncertainty: null, samples: 8 }
  }
})
const draft: Progress['drafts'][number] = {
  attemptId: 'attempt_1',
  number: 1,
  name: 'Only the diff',
  state: 'scored',
  standing: 'best',
  withdrawal: null,
  reasons: [],
  moreReasons: 0,
  changes: ['/prompt'],
  moreChanges: 0,
  score: score(50_000)
}
const search: Page['search'] = {
  searchId: 'one',
  name: 'Cheaper reviews',
  createdAt: 1,
  drafts: 0,
  folders: 0,
  state: 'planned',
  optimizer: null,
  check: null
}
const check: Page['search']['check'] = {
  attemptId: 'attempt_1',
  name: 'Only the diff',
  isBaseline: false,
  attempts: 8,
  done: 0,
  tested: 0,
  folders: 1,
  scoresWhatIsThere: false
}
const progress: Progress = {
  stopReason: null,
  best: null,
  sinceProgress: 0,
  spentMicros: 400_000,
  spend: {
    operations: [],
    byKind: [],
    totalMicros: null,
    knownMicros: 0,
    unknownOperations: 0,
    unmeteredOperations: 0
  },
  baseline: score(400_000),
  offset: 0,
  pageSize: 20,
  draftCount: 0,
  drafts: [],
  shortlist: null
}
const brief: NonNullable<Page['brief']> = {
  version: 1,
  attemptId: 'attempt_1',
  seed: 'seed',
  parentDigest: 'a'.repeat(64),
  targetMetricId: 'cost',
  stretchTarget: null,
  metrics: [],
  constraints: [],
  allowedChanges: [],
  protectedPaths: [],
  earlierOutcomes: [],
  deadlineAt: 2
}
const start = { by: 'owner', at: 1, deadlineAt: 2 }

let page: Page
let acts: Record<string, unknown>[]
let answers: Record<string, unknown>
let status: string
let opened: string[]
let panel: ReturnType<typeof experimentsPanel>

beforeEach(async () => {
  document.body.innerHTML = '<div id="results"></div>'
  acts = []
  answers = {}
  status = ''
  opened = []
  page = {
    search,
    proposalId: null,
    file,
    start: null,
    preview: { digest: 'd1', cases: 8, families: 8, attempts: 8, reasons: [] },
    refusals: [],
    progress: null,
    brief: null,
    foldersElsewhere: 0
  }
  host.invoke = async (command, input) => {
    if (command === 'experiments.read') {
      return { counts: { open: 0, ended: 0 }, folders: 0, experiments: [] }
    }
    if (command === 'datasets.upload') {
      return {}
    }
    if (command === 'searches.act') {
      acts.push(input)
      return answers[String(input.action)] ?? { searchId: 'one' }
    }
    return input.view === 'list'
      ? { counts: { open: 1, ended: 0 }, folders: 0, searches: [page.search] }
      : (answers[String(input.view)] ?? page)
  }
  panel = experimentsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { section: 'experiments', projectKey: 'project:shop' },
    say: (message: string) => (status = message),
    draw: (nodes: Node[]) => document.getElementById('results')?.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    openChange: (proposalId: string) => opened.push(proposalId)
  })
  await panel.show()
})

const text = () => document.body.textContent ?? ''
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(({ textContent }) => textContent === name)
const press = (name: string) => {
  const [found] = buttons(name)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  found.click()
}
const pageWith = (change: Partial<Page>): Page => ({ ...page, preview: null, ...change })
async function openSearch() {
  press('Searches')
  await vi.waitFor(() => expect(buttons('Cheaper reviews')).toHaveLength(1))
  press('Cheaper reviews')
  await vi.waitFor(() => expect(text()).toContain('Can a shorter prompt'))
}
function choose(label: string, value: unknown) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!input) {
    throw new Error(`No ${label} in: ${text()}`)
  }
  Object.defineProperty(input, 'files', { value: [new File([JSON.stringify(value)], 'a.json')] })
  input.dispatchEvent(new Event('change'))
}
/** What the page put on the clipboard. */
function watchClipboard() {
  const copied: string[] = []
  Object.assign(document, {
    execCommand: () => copied.push(document.querySelector('textarea')?.value ?? '') > 0
  })
  return copied
}

it('says what a start uses up, and starts only what was on the screen', async () => {
  await openSearch()
  expect(text()).toContain(
    'Starting a search retires validation and holdout cases that already have results.'
  )
  press('Start search')
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: 'start', shownDigest: 'd1' }]))
  press('Back to Searches')
  await vi.waitFor(() => expect(buttons('Back to Experiments')).toHaveLength(1))
  press('Back to Experiments')
  await vi.waitFor(() => expect(buttons('Try the sample')).toHaveLength(1))
})

it('says in words why a goal can’t be judged, and offers no start', async () => {
  const reasons = [
    {
      code: 'baseline_inconclusive',
      subject: 'limit_unknown:hidden-tests-passed',
      evidenceIds: []
    },
    {
      code: 'baseline_inconclusive',
      subject: 'constraint_unknown:search:minimum-units',
      evidenceIds: []
    }
  ]
  page.preview = { digest: 'd1', cases: 2, families: 2, attempts: 2, reasons }
  await openSearch()
  expect(text()).toContain('Too few cases to judge this: Hidden tests passed')
  expect(text()).toContain('Too few cases to judge this: Minimum evidence')
  expect(text()).not.toMatch(/limit_unknown|minimum-units/)
  expect(buttons('Start search')).toEqual([])
})

it('warns before a draft is added, sends it for the brief on the screen, and says why a file is refused', async () => {
  page = pageWith({ search: { ...search, state: 'draft' }, start, progress })
  page.brief = {
    ...brief,
    earlierOutcomes: [{ code: 'limit_failed', subject: 'hidden-tests-passed' }]
  }
  await openSearch()
  expect(text()).toContain('Only development cases are shown to whoever drafts.')
  expect(text()).toContain('Each draft also retires validation and holdout cases')
  expect(text()).toContain('It is outside the limit for this metric. (Hidden tests passed)')
  expect(text()).toContain('Cost of draftingNot measured')
  expect(text()).toContain('Limit for all drafts$100.00')

  answers['add-draft'] = {
    searchId: 'one',
    reasons: [{ code: 'draft_file_malformed', subject: 'artifact' }]
  }
  choose('Add a draft…', { name: 'No setup' })
  await vi.waitFor(() =>
    expect(text()).toContain('This part of the draft file is missing or isn’t valid. (artifact)')
  )
  expect(acts).toMatchObject([{ action: 'add-draft', searchId: 'one', attemptId: 'attempt_1' }])
})

it('copies the whole brief', async () => {
  page = pageWith({ search: { ...search, state: 'draft' }, progress, brief })
  const { invoke } = host
  host.invoke = async (command, input) =>
    input.view === 'brief'
      ? input.offset === 0
        ? { text: 'first ', nextOffset: 6 }
        : { text: 'second', nextOffset: null }
      : invoke(command, input)
  await openSearch()
  const copied = watchClipboard()
  press('Copy brief')
  await vi.waitFor(() => expect(status).toBe('Copied.'))
  expect(copied).toEqual(['first second'])
})

it('gives whoever works in a folder the whole setup, and shows a shorter one', async () => {
  page = pageWith({
    search: { ...search, state: 'attempts', folders: 1, check },
    progress
  })
  answers.folders = {
    search: page.search,
    arms: [{ id: 'attempt_1', name: 'Only the diff', setup: 'Read', isWholeSetup: false }],
    environment: 'macOS 26',
    providers: 'Model 5',
    folders: [
      {
        workspaceId: 'w1',
        path: '/profile/w1',
        phase: 'open',
        arm: 'attempt_1',
        number: 1,
        task: 'Fix it.',
        isWholeTask: true
      }
    ]
  }
  answers.setup = { text: 'Read the diff.', nextOffset: null }
  await openSearch()
  expect(text()).toContain('Trying the draft: Only the diff')
  press('Show folders')
  await vi.waitFor(() => expect(text()).toContain('Attempt 1: Only the diff'))
  const copied = watchClipboard()
  press('Copy list')
  await vi.waitFor(() => expect(status).toBe('List copied.'))
  expect(copied[0]).toContain('How to work: Read the diff.')
  press('Back to the search')
  await vi.waitFor(() => expect(buttons('Show folders')).toHaveLength(1))
})

it('freezes the shortlist on the screen, and then offers no way to change it', async () => {
  const shortlist = {
    digest: 'shown',
    names: ['Only the diff'],
    withdrawals: ['candidate-withdrawn' as const],
    frozenAt: null
  }
  const rejected: Progress['drafts'][number] = {
    ...draft,
    attemptId: 'attempt_2',
    number: 2,
    name: 'Again',
    state: 'discarded',
    standing: null,
    reasons: [{ code: 'duplicate_candidate', subject: 'Only the diff' }],
    score: null
  }
  const stopped: Progress = {
    ...progress,
    stopReason: { code: 'no_progress', subject: '5', evidenceIds: [] },
    best: { name: draft.name, number: 1, score: draft.score },
    draftCount: 2,
    drafts: [rejected, draft],
    shortlist
  }
  page = pageWith({
    search: { ...search, state: 'stopped' },
    start,
    progress: stopped
  })
  await openSearch()
  expect(text()).toContain('Stopped: The last drafts brought no progress: 5.')
  expect(text()).toContain('It is the same as an earlier setup. (Only the diff)')
  expect(text()).toContain('Validation results are still hidden.')
  expect(text()).toContain('Only the diff (Withdrawn: Someone withdrew this candidate.)')
  page.progress = { ...stopped, shortlist: { ...shortlist, frozenAt: 1 } }
  press('Freeze the shortlist')
  await vi.waitFor(() => expect(buttons('Copy shortlist')).toHaveLength(1))
  expect(acts).toMatchObject([{ action: 'freeze-shortlist', shownDigest: 'shown' }])
  expect(buttons('Freeze the shortlist')).toEqual([])
  expect(buttons('Add a draft…')).toEqual([])
})

it('opens the search of a change from Improvements at once, and leads back to it', async () => {
  const shortlist = {
    digest: 'shown',
    names: ['Only the diff'],
    withdrawals: [null],
    frozenAt: 1
  }
  page = pageWith({
    search: { ...search, state: 'frozen' },
    proposalId: 'change-1',
    start,
    progress: { ...progress, shortlist }
  })
  panel.reset({ searchId: 'one' })
  await panel.show('heading')
  expect(text()).toContain('compare the shortlist on validation cases')
  expect(text()).not.toContain('new experiment plan')
  press('Open the change')
  expect(opened).toEqual(['change-1'])
})

it('asks before it stops a search', async () => {
  page = pageWith({ search: { ...search, state: 'draft' }, progress, brief })
  await openSearch()
  press('Stop search')
  expect(text()).toContain('A draft that is being tried no longer counts.')
  expect(acts).toEqual([])
  press('Stop search')
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: 'stop', searchId: 'one' }]))
})

it('gives a paired device the number of searches', async () => {
  const { invoke } = host
  host.invoke = async (command, input) =>
    command === 'searches.read' ? { counts: { open: 2, ended: 1 } } : invoke(command, input)
  press('Searches')
  await vi.waitFor(() => expect(text()).toContain('Not finished2Ended1'))
  expect(text()).toContain('only in the desktop app')
})

it('approves an optimizer from the started search page', async () => {
  page = pageWith({
    start,
    search: { ...search, state: 'searching', optimizer: null }
  })
  await openSearch()
  expect(text()).toContain('Optimizer drafting')
  const setValue = (id: string, value: string): void => {
    const input = document.querySelector<HTMLInputElement>(`#${id}`)
    if (!input) {
      throw new Error(`No ${id} in: ${text()}`)
    }
    input.value = value
  }
  setValue('optimizer-agent', 'claude')
  setValue('optimizer-model', 'model-a')
  setValue('optimizer-cost', '1000000')
  setValue('optimizer-time', '600000')
  press('Approve optimizer')
  await vi.waitFor(() =>
    expect(acts).toMatchObject([
      {
        action: 'approve-optimizer',
        searchId: 'one',
        agent: 'claude',
        model: 'model-a',
        costMicros: 1_000_000,
        activeMs: 600_000
      }
    ])
  )
})

it('shows an enabled optimizer and offers to turn it off', async () => {
  page = pageWith({
    start,
    search: {
      ...search,
      state: 'searching',
      optimizer: {
        state: 'enabled',
        agent: 'claude',
        model: 'model-a',
        costMicros: 1_000_000,
        activeMs: 600_000,
        isApplied: true
      }
    }
  })
  await openSearch()
  expect(text()).toContain('An optimizer drafts this search’s drafts')
  expect(text()).toContain('Approved before this search started')
  expect(buttons('Turn off optimizer')).toHaveLength(1)
})
