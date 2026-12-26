import { Window } from 'happy-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  AGENT,
  openImprovements,
  PROJECT,
  repeatedFailures,
  type Improvements
} from '../../plugins/evaluations/src/proposals/improvement-scene.fixture'
import { analysisCatalog } from '../../plugins/evaluations/src/proposals/analysis-record'
import { digest, PARENT_ARTIFACT } from '../../plugins/evaluations/src/proposals/proposal-fixtures'
import { catalogEntries } from '../../plugins/evaluations/src/proposals/record-catalog'
import { proposalKey } from '../../plugins/evaluations/src/proposals/proposal-store'
import {
  listProposals,
  proposalDetail
} from '../../plugins/evaluations/src/proposals/proposal-views'
import { ScriptedWork } from '../../plugins/evaluations/src/proposals/scripted-work.fixture'
import { decisionReasons } from '../../plugins/evaluations/src/ui/decision-reasons.js'
import { improvementsPanel } from '../../plugins/evaluations/src/ui/improvements-panel.js'
import { runValues } from '../../plugins/evaluations/src/ui/run-values.js'
import runTexts from '../../plugins/evaluations/src/ui/translations.json'
import experimentTexts from '../../plugins/evaluations/src/ui/translations-experiments.json'
import improvementTexts from '../../plugins/evaluations/src/ui/translations-improvements.json'
import reasonTexts from '../../plugins/evaluations/src/ui/translations-reasons.json'
import searchTexts from '../../plugins/evaluations/src/ui/translations-searches.json'

const host = vi.hoisted(() => ({
  observed: (): unknown => null,
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))
vi.mock('../../plugins/evaluations/src/proposals/observation-source', () => ({
  observeProject: () => host.observed()
}))

const texts = new Map<string, string>(
  [runTexts, experimentTexts, searchTexts, reasonTexts, improvementTexts].flatMap(({ en }) =>
    Object.entries(en)
  )
)
const has = (name: string) => texts.has(name)
const t = (name: string, values: Record<string, unknown> = {}) =>
  (texts.get(name) ?? name).replaceAll(/\{(\w+)\}/g, (_match, field: string) =>
    String(values[field])
  )
const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)

let scene: Improvements
let work: ScriptedWork
let said: string

// The database needs Node's own test environment, so the page is made here.
beforeEach(() => {
  vi.stubGlobal('document', new Window().document)
  said = ''
  host.observed = repeatedFailures
  work = new ScriptedWork()
  work.now = Date.now()
})
afterEach(() => {
  scene.db.close()
  vi.unstubAllGlobals()
})

/** The panel over the section's own commands. The first analysis has found one pattern. */
async function open() {
  scene = await openImprovements(() => work)
  host.invoke = (command, input) => scene.run(command, input)
  await scene.run('proposals.act', { action: 'analyze', from: 0, to: 5_000 })
  const panel = improvementsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { projectKey: PROJECT, section: 'improvements' },
    say: (text: string) => {
      said = text
    },
    draw: (nodes: Node[]) => document.body.replaceChildren(...nodes),
    explain: (error: unknown) => {
      said = String(error)
    },
    openRun: () => {},
    openSearch: () => {},
    openExperiment: () => {}
  })
  await panel.show('heading')
}

const text = () => document.body.textContent ?? ''
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(({ textContent }) => textContent === name)
/** Waits for the answer to the click before it, which says something else than `Working…`. */
async function click(name: string) {
  const [target] = await vi.waitFor(() => {
    const found = buttons(name)
    if (found.length === 0) {
      throw new Error(`No ${name} button in: ${text()}`)
    }
    return found
  })
  target.click()
  await vi.waitFor(() => expect(said).not.toBe('Working…'))
}
function type(id: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`#${id}`)
  if (!input) {
    throw new Error(`No field ${id} in: ${text()}`)
  }
  input.value = value
}
async function draftFromPanel() {
  await click('Draft a change')
  await vi.waitFor(() => expect(document.querySelector('#draft-limit')).not.toBeNull())
  type('draft-environment', 'macOS 26')
  type('draft-providers', 'Model 5')
  type('draft-limit', '40')
  type('draft-attempt-limit', '0.05')
  type('draft-until', nextWeek)
  await click('Draft a change')
  await vi.waitFor(() => expect(text()).toContain('Back to Improvements'))
}
/** What the store holds about the only draft. */
function stored() {
  const [only] = listProposals(scene.records, PROJECT, {}).items
  return only ? proposalDetail(scene.records, proposalKey(PROJECT, only.id)) : null
}

it('shows how often a pattern was seen, also when it isn’t known, and claims no cause', async () => {
  await open()
  const confirmed = [...document.querySelectorAll('section')].find(
    (section) => section.getAttribute('aria-label') === 'The same check fails again'
  )
  expect(confirmed?.textContent).toContain('Confirmed')
  expect(confirmed?.textContent).toContain('Seen in 12 of 52 issues. Unknown for 0.')
  expect(confirmed?.textContent).toContain('This is a link, not a proven cause.')
  expect(text()).toContain('Observed, not confirmed')
  expect(text()).toContain('Unknown for 52.')
  // Every pattern kind is looked for now, so the page no longer lists kinds nobody looks for.
  expect(text()).not.toContain('Not looked for yet')
  expect(buttons('Draft a change')).toHaveLength(1)
})

it('lets a person approve what the panel drafted, and starts nothing before that', async () => {
  await open()
  await draftFromPanel()
  await click('Ask for approval')
  await click('Approve up to $40.00')
  await click('Prepare')
  expect(work.arrived).toEqual([])
  await click('Start')
  expect(text()).toContain('No agent starts: people make the attempts.')
  expect(work.arrived).toEqual([])
  buttons('Start')[0]?.click()
  await vi.waitFor(() => expect(text()).toContain('Searching for a better setup'))
  expect(work.arrived).toMatchObject([{ kind: 'search', limitMicros: 20_000_000 }])
})

it('refuses an approval of something else than what was on screen', async () => {
  await open()
  await draftFromPanel()
  await click('Ask for approval')
  await vi.waitFor(() => expect(buttons('Approve up to $40.00')).toHaveLength(1))
  const direct = host.invoke
  host.invoke = (command, input) =>
    direct(command, input.action === 'authorize' ? { ...input, shownDigest: digest('9') } : input)
  await click('Approve up to $40.00')
  expect(said).toBe('This isn’t what you had on screen. Look at it again before you decide.')
  expect(buttons('Prepare')).toEqual([])
  expect(buttons('Approve up to $40.00')).toHaveLength(1)
})

it('finds the same work again when the worker restarts while it is being sent', async () => {
  await open()
  await draftFromPanel()
  await click('Ask for approval')
  await click('Approve up to $40.00')
  await click('Prepare')
  await click('Start')
  work.faultOf = (call) => (call === 'start' ? 'lose-answer' : null)
  buttons('Start')[0]?.click()
  await vi.waitFor(() => expect(text()).toContain('Quirky is checking whether this started.'))

  work.faultOf = () => null
  scene.restart()
  vi.useFakeTimers({ now: Date.now() + 120_000, toFake: ['Date'] })
  await scene.pass().finally(() => vi.useRealTimers())
  expect(work.arrived).toHaveLength(1)
  expect(work.runs.size).toBe(1)
  expect(stored()?.work).toMatchObject([{ status: 'running' }])
})

it('says that a draft is out of date once the pipeline has changed', async () => {
  await open()
  await draftFromPanel()
  scene.pipelines.unavailable = 'incompatible'
  await scene.pass()
  expect(stored()?.proposal.status).toBe('draft')

  const newer = { id: 'feature', revision: 2, digest: digest('f'), definition: PARENT_ARTIFACT }
  Object.assign(scene.pipelines, { unavailable: null, answer: { definition: newer } })
  scene.restart()
  await scene.pass()
  await click('Back to Improvements')
  await click('The same check fails again')
  await vi.waitFor(() =>
    expect(text()).toContain('The current setup changed after this was drafted. Draft it again.')
  )
  expect(buttons('Ask for approval')).toEqual([])
})

it('can’t be started once the stored runs behind it are deleted', async () => {
  await open()
  await draftFromPanel()
  await click('Ask for approval')
  await click('Approve up to $40.00')
  await vi.waitFor(() => expect(buttons('Prepare')).toHaveLength(1))
  // Deleting them deletes the success rule too, and then nothing can be observed.
  host.observed = () => null
  await scene.pass()
  await click('Back to Improvements')
  await click('The same check fails again')
  await vi.waitFor(() => expect(text()).toContain('The runs behind this changed or are gone.'))
  await click('Prepare')
  expect(said).toBe('The runs behind this changed or are gone.')
  expect(stored()?.proposal.status).toBe('authorized')
})

it('keeps what was typed when a draft can’t be saved', async () => {
  await open()
  scene.pipelines.unavailable = 'incompatible'
  await click('Draft a change')
  await vi.waitFor(() => expect(document.querySelector('#draft-limit')).not.toBeNull())
  type('draft-environment', 'macOS 26')
  type('draft-providers', 'Model 5')
  type('draft-limit', '40')
  type('draft-attempt-limit', '0.05')
  type('draft-until', nextWeek)
  await click('Draft a change')
  expect(said).toBe('Update Pipelines to draft changes here.')
  expect(document.querySelector<HTMLInputElement>('#draft-environment')?.value).toBe('macOS 26')
})

it('offers no approval once the cases that the draft is about are replaced, and says so', async () => {
  await open()
  await draftFromPanel()
  expect(buttons('Ask for approval')).toHaveLength(1)
  scene.datasets.partitions.freeze({ 'family-0': 'development' }, 'owner')
  await click('Back to Improvements')
  await click('The same check fails again')
  await vi.waitFor(() =>
    expect(text()).toContain('The cases changed after this was drafted. Draft it again.')
  )
  expect(buttons('Ask for approval')).toEqual([])
  expect(buttons('Dismiss')).toHaveLength(1)
})

it('looks every week only while a person wants it, and once for each week', async () => {
  await open()
  const count = () => catalogEntries(scene.records, PROJECT, analysisCatalog).length
  const before = count()
  await scene.pass()
  expect(count()).toBe(before)
  await scene.run('proposals.act', { action: 'schedule', on: true })
  host.observed = () => ({ ...repeatedFailures(), asOf: Date.now() })
  for (const _worker of ['first', 'restarted']) {
    scene.restart()
    await scene.pass()
  }
  expect(count()).toBe(before + 1)
})

it('gives a paired device numbers only, and lets it decide nothing', async () => {
  await open()
  const device = { kind: 'paired-device' as const }
  // The paired numbers say exactly what the owner-visible reads say, counted page by page
  // here: no catalogue text, no identities, and no total the owner cannot also see.
  const ownerPages = async (view: 'findings' | 'list', keep: (item: object) => boolean) => {
    let kept = 0
    let cursor: string | null = null
    do {
      const page = await scene.run('proposals.read', { view, cursor })
      const items = page[view === 'findings' ? 'findings' : 'proposals']
      if (!Array.isArray(items)) {
        throw new Error('owner_page_without_items')
      }
      for (const item of items) {
        if (typeof item === 'object') {
          if (item !== null) {
            if (keep(item)) {
              kept += 1
            }
          }
        }
      }
      const next = page.nextCursor
      cursor = typeof next === 'string' ? next : null
    } while (cursor !== null)
    return kept
  }
  const paired = await scene.run('proposals.read', { view: 'findings' }, device)
  expect(Object.keys(paired).sort()).toEqual(['canManage', 'confirmed', 'findings', 'proposals'])
  expect(paired).toEqual({
    canManage: false,
    findings: await ownerPages('findings', () => true),
    confirmed: await ownerPages('findings', (item) =>
      'isConfirmed' in item ? item.isConfirmed === true : false
    ),
    proposals: await ownerPages('list', (item) =>
      'status' in item ? (item.status !== 'dismissed' ? item.status !== 'stale' : false) : true
    )
  })
  for (const [command, input] of [
    ['proposals.read', { view: 'list' }],
    ['proposals.act', { action: 'schedule', on: true }]
  ] as const) {
    await expect(scene.run(command, input, device)).rejects.toThrow('scope_denied')
  }
  const byAgent = { source: AGENT }
  await expect(
    scene.run('proposals.act', { action: 'schedule', on: true }, byAgent)
  ).rejects.toThrow('scope_denied')
})
