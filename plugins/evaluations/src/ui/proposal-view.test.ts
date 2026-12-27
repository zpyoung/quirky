// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { readProposal } from '../proposals/improvement-reads'
import { decisionReasons } from './decision-reasons.js'
import { improvementsPanel } from './improvements-panel.js'
import { runValues } from './run-values.js'
import runTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import improvementTexts from './translations-improvements.json'
import reasonTexts from './translations-reasons.json'
import searchTexts from './translations-searches.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const messages = new Map(
  [runTexts, reasonTexts, frontierTexts, experimentTexts, searchTexts, improvementTexts].flatMap(
    ({ en }) => Object.entries(en)
  )
)
const t = (key: string, values: Record<string, unknown> = {}) =>
  (messages.get(key) ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const has = (key: string) => messages.has(key)

/** What the worker answers. A type only, because its code needs a database. */
type Page = NonNullable<Awaited<ReturnType<typeof readProposal>>>

const preview = {
  digest: 'shown',
  names: ['Names the cause'],
  withdrawals: [null],
  cases: 7,
  families: 7,
  attempts: 14,
  limitMicros: 7_000_000,
  reasons: []
}
const search: Page['work'][number] = {
  kind: 'search',
  status: 'closed',
  reference: 'search-1',
  refusal: undefined
}

let page: Page
let acts: Record<string, unknown>[]
let opened: string[]

beforeEach(() => {
  document.body.innerHTML = '<div id="results"></div>'
  acts = []
  opened = []
  page = {
    id: 'change-1',
    revision: 5,
    digest: 'change',
    title: 'Clearer repairs',
    status: 'searching',
    isByAgent: false,
    patternId: null,
    contrast: null,
    hypothesis: {
      statement: 'A clearer prompt solves more.',
      metricId: 'hidden-tests-passed',
      direction: 'maximize',
      minimumEffect: 0.1,
      falsifiers: []
    },
    pipeline: { id: 'feature', revision: 1, digest: 'a'.repeat(64) },
    cohort: { taskClass: 'review', risk: 'low' },
    change: { kind: 'direct' },
    searchAvailable: true,
    searchPreview: null,
    search: { searchId: 'search-1', state: 'frozen', drafts: 1 },
    comparison: { preview },
    spendLimitMicros: 40_000_000,
    negativeCases: [],
    rejectionConditions: [],
    rollbackTriggers: [],
    isEvidenceStale: false,
    authorization: null,
    dismissal: null,
    verdicts: [],
    spend: { authorizedMicros: 0, chargedMicros: 0, heldMicros: 0, hasUnknownCost: false },
    work: [search],
    history: []
  }
  host.invoke = async (command, input) => {
    if (command === 'proposals.act') {
      acts.push(input)
      return { ok: true }
    }
    return page
  }
})

async function show() {
  const panel = improvementsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { section: 'improvements', projectKey: 'project:shop' },
    say: () => {},
    draw: (nodes: Node[]) => document.getElementById('results')?.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    openRun: () => {},
    openSearch: (id: string) => opened.push(`search ${id}`),
    openExperiment: (id: string) => opened.push(`experiment ${id}`)
  })
  panel.reset({ proposalId: 'change-1' })
  await panel.show('heading')
}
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

it('asks before a comparison uses up its cases, and starts only what was on the screen', async () => {
  await show()
  expect(text()).toContain('Can cost up to$7.00')
  expect(text()).not.toContain('Withdrawn')
  press('Compare the shortlist')
  expect(text()).toContain('These validation cases can only compare one shortlist.')
  expect(acts).toEqual([])
  press('Compare the shortlist')
  await vi.waitFor(() =>
    expect(acts).toMatchObject([{ action: 'compare', shownDigest: 'shown', expectedRevision: 5 }])
  )
})

it('offers to approve more only when that is what a comparison lacks', async () => {
  const lacking = (code: string) => ({
    preview: { ...preview, reasons: [{ code, subject: null, evidenceIds: [] }] }
  })
  page.comparison = lacking('limit_above_authorization')
  await show()
  expect(text()).toContain('This could cost more than what you approved.')
  expect(buttons('Compare the shortlist')).toEqual([])
  expect(buttons('Approve up to $40.00')).toHaveLength(1)

  page.comparison = lacking('sample_below_minimum')
  await show()
  expect(text()).toContain('Too few independent issues.')
  expect(buttons('Approve up to $40.00')).toEqual([])
})

it('says that a setup of the shortlist was withdrawn before its cases are used up', async () => {
  page.comparison = { preview: { ...preview, withdrawals: ['candidate-withdrawn'] } }
  await show()
  expect(text()).toContain('Names the cause (Withdrawn: Someone withdrew this candidate.)')
})

it('leads to the search and to the comparison, and says when a search found nothing', async () => {
  page.work = [search, { ...search, kind: 'experiment', reference: 'experiment-1' }]
  await show()
  press('Search for a better setup')
  press('Comparison on validation cases')
  expect(opened).toEqual(['search search-1', 'experiment experiment-1'])

  page.comparison = { preview: null }
  page.search = { searchId: 'search-1', state: 'empty', drafts: 1 }
  await show()
  expect(text()).toContain('The search ended without a shortlist')
  expect(buttons('Dismiss')).toHaveLength(1)
})

it('says why a draft is out of date', async () => {
  page.status = 'stale'
  for (const [type, why] of [
    ['parent-changed', 'The current setup changed after this was drafted. Draft it again.'],
    ['search-expired', 'Its last day has passed. Draft it again.'],
    ['cases-changed', 'The cases changed after this was drafted. Draft it again.']
  ]) {
    page.history = [
      { type: 'draft', at: 1 },
      { type, at: 2 }
    ]
    await show()
    expect(text()).toContain(why)
    expect(buttons('Dismiss')).toEqual([])
  }
})

it('never shows a cost that isn’t known yet as zero, or a part of it as the whole', async () => {
  const spentWith = async (spend: Partial<Page['spend']>) => {
    page.spend = { ...page.spend, chargedMicros: 0, heldMicros: 0, ...spend }
    await show()
    return document.querySelector('[aria-label="Work"]')?.textContent
  }
  expect(await spentWith({ chargedMicros: 0 })).toContain('Spent$0.00')
  expect(await spentWith({ heldMicros: 7_000_000 })).toContain('SpentUnavailable')
  expect(
    await spentWith({ chargedMicros: 1_400_000, heldMicros: 7_000_000, hasUnknownCost: true })
  ).toContain('SpentAt least $1.40')
})

it('says that agents can read why a draft is dismissed, until it was started', async () => {
  page.status = 'draft'
  await show()
  expect(text()).toContain('Agents that draft can read this reason.')
  page.status = 'searching'
  await show()
  expect(buttons('Dismiss')).toHaveLength(1)
  expect(text()).not.toContain('Agents that draft can read this reason.')
})

it('names the kind of task and its risk, and shows a result without a way to put it in use', async () => {
  const reasons = [{ code: 'evidence_recorded', subject: null }]
  page.verdicts = [{ outcome: 'eligible', withdrawal: null, reasons }]
  await show()
  expect(text()).toContain('Kind of taskReviewRiskLow')
  expect(text()).toContain('Better than the current setup')
  expect(text()).toContain('they can’t support a change in use')
  expect(text()).not.toContain('Withdrawn')

  page.verdicts = [{ outcome: 'eligible', withdrawal: 'candidate-withdrawn', reasons }]
  await show()
  expect(text()).toContain('Withdrawn: Someone withdrew this candidate.')
})
