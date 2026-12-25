// @vitest-environment happy-dom
import type {
  ResourceProviderFrame,
  ResourceSnapshot,
  ResourceUnavailableReason
} from '@quirky/plugin-sdk/live-resources'
import { PINNED_VIEW } from '@quirky/plugin-sdk/resource-views-fixtures'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResourceSource } from '../resource-entry'

type Input = Record<string, unknown> & { projectKey: string }
type Target = { slotId: string; projectKey: string; resourceId?: string }

const host = vi.hoisted(() => ({
  slot: (_target: Target) => {},
  /** The SDK tells every handler. */
  handlers: {
    hidden: new Set<() => void>(),
    shown: new Set<() => void>(),
    resync: new Set<() => void>()
  },
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: () => {},
  onPanelResync: (handler: () => void) => host.handlers.resync.add(handler),
  onPanelHidden: (handler: () => void) => host.handlers.hidden.add(handler),
  onPanelShown: (handler: () => void) => host.handlers.shown.add(handler),
  onPanelSlot: (handler: typeof host.slot) => {
    host.slot = handler
  },
  registerView: () => {}
}))

const ONE = 'project:one'
const TWO = 'folder:two'
const NOW = 1790000000000
const ok = (value: object) => ({ ok: true, value })
const run = (id: string): ResourceSource => ({
  kind: 'record',
  identity: id,
  name: `Run ${id}`,
  pluginKey: 'quirky.pipelines',
  recordType: 'run',
  recordId: id,
  recordRevision: null
})
const view: ResourceSource = {
  kind: 'record',
  identity: 'view',
  name: 'Run cost and progress',
  pluginKey: PINNED_VIEW.pin.pluginKey,
  recordType: 'view',
  recordId: PINNED_VIEW.pin.id,
  recordRevision: '1'
}
const pin = (id: string, source: ResourceSource) => ({
  entry: {
    id,
    revision: 1,
    source,
    user: { label: id },
    guidance: null,
    excerpt: 'Why it is pinned',
    pinnedAt: 1,
    binding: { revision: 1, sourceRevision: null, boundAt: 1 }
  },
  shelf: 'pins'
})

type Delivery = {
  delivery?: string
  revision?: number
  missing?: string[]
  health?: ResourceSnapshot['health']
}
function snapshot(
  { projectKey, resource }: Input,
  { delivery, revision = 1, missing = [], health = { state: 'healthy', reason: null } }: Delivery
) {
  const body: Extract<ResourceProviderFrame, { kind: 'snapshot' }> = {
    kind: 'snapshot',
    reset: null,
    cursor: { schema: 1, epoch: 'e1', revision },
    freshness: { observedAt: NOW, staleAt: null },
    coverage: { state: missing.length > 0 ? 'partial' : 'complete', missing },
    health,
    records: [
      {
        id: 'summary',
        value: {
          ...(delivery === undefined ? {} : { delivery }),
          progress: { done: 1, total: 2 },
          sources: [
            { id: 'run', state: 'current', revision: 3 },
            missing.includes('cost')
              ? { id: 'cost', state: 'withheld', revision: null }
              : { id: 'cost', state: 'current', revision: 4 }
          ]
        }
      }
    ]
  }
  const address = { version: 1, hostId: 'local', projectKey, keyspace: 1, schema: 1 }
  return {
    contract: 1,
    expiresAt: NOW + 300_000,
    address: { ...address, ...Object(resource) },
    ...body
  }
}

/** What the host holds for one follower: a turn waits until the test gives it an answer. */
let turns: { input: Input; answer: (value: unknown) => void; fail: (error: Error) => void }[]
const lastTurn = () => turns.at(-1)!
const give = (state: Delivery, turn = lastTurn()) =>
  turn.answer({
    status: 'frame',
    subscription: 'sub_1',
    at: NOW,
    frame: snapshot(turn.input, state)
  })
const refuse = (reason: ResourceUnavailableReason | 'too_many_subscriptions') =>
  lastTurn().answer({ status: 'unavailable', reason })

/** Stands in for the browser, which tells what is on screen. */
class Screen {
  static open: Screen[] = []
  readonly nodes = new Set<Element>()
  constructor(private readonly tell: (entries: object[]) => void) {
    Screen.open.push(this)
  }
  observe(node: Element) {
    this.nodes.add(node)
  }
  unobserve(node: Element) {
    this.nodes.delete(node)
  }
  scroll(isIntersecting: boolean) {
    this.tell([...this.nodes].map((target) => ({ target, isIntersecting })))
  }
}
const tellPanel = (topic: keyof typeof host.handlers) =>
  host.handlers[topic].forEach((tell) => tell())
const scroll = (isSeen: boolean) => Screen.open.at(-1)!.scroll(isSeen)

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const row = (id: string) => find(`[data-pin="${id}"]`)
const livePart = (id = 'Release') => row(id).querySelector<HTMLElement>('.live')!
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!
    .click()
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const phase = (expected: string, id?: string) =>
  vi.waitFor(() => expect(livePart(id).dataset.live).toBe(expected))

let pins: ReturnType<typeof pin>[]
let layout: object
let answers: Record<string, (input: Input) => unknown>

async function openHome(projectKey = ONE) {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  host.slot({ slotId: 'project-home', projectKey, resourceId: 'home' })
  await vi.waitFor(() => expect(find('#home').hidden).toBe(false))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubGlobal('IntersectionObserver', Screen)
  turns = []
  pins = [pin('Release', run('run_1'))]
  layout = { compact: false, collapsed: [] }
  answers = {
    'panel.projects': () => ({
      canEdit: true,
      projects: [
        { key: ONE, label: 'App', group: null, kind: 'project' },
        { key: TWO, label: 'Notes', group: null, kind: 'folder' }
      ]
    }),
    'home.read': () =>
      ok({
        note: { lastOutcome: null, nextStep: 'Watch the cutover', revision: 1, editedAt: 1 },
        layout,
        order: { revision: 1 },
        pins: { items: pins, health: [], total: pins.length, nextCursor: null }
      }),
    'home.section': () => ok({ state: 'ready', checkedAt: 1, items: [], total: 0 }),
    'home.layout': () => ok({ status: 'updated', layout }),
    'live.release': () => ok({ status: 'released' }),
    'live.follow': (input) =>
      new Promise((resolve, reject) => {
        turns.push({ input, answer: (value) => resolve(ok(Object(value))), fail: reject })
      }),
    'live.read': (input) =>
      ok({ status: 'open', at: NOW, frame: snapshot(input, { delivery: 'running' }) })
  }
  host.invoke.mockReset().mockImplementation(async (command, request) => answers[command](request))
})
afterEach(() => {
  // Ends what the panel still follows.
  tellPanel('hidden')
  Object.values(host.handlers).forEach((handlers) => handlers.clear())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('follows a run only while its pin is on screen, and lets go of it in every other place', async () => {
  await openHome()
  expect(sent('live.follow')).toEqual([])
  scroll(true)
  expect(sent('live.follow')).toEqual([
    {
      projectKey: ONE,
      resource: { provider: 'quirky.pipelines', type: 'run-delivery', key: 'run_1' }
    }
  ])
  give({ delivery: 'running' })
  await phase('live')
  expect(livePart().textContent).toContain('Running')
  expect(livePart().textContent).toContain('1 of 2 stages done')
  expect(livePart().textContent).toContain('Source revisions: Run 3 · Costs 4')

  const released = () => sent('live.release').length
  for (const [leave, back] of [
    [() => scroll(false), () => scroll(true)],
    [() => tellPanel('hidden'), () => tellPanel('shown')]
  ]) {
    const before = released()
    const asked = turns.length
    leave()
    expect(released()).toBe(before + 1)
    back()
    expect(turns).toHaveLength(asked + 1)
    expect(lastTurn().input).toMatchObject({ since: { epoch: 'e1' } })
    give({ delivery: 'running' })
    await vi.waitFor(() => expect(turns).toHaveLength(asked + 2))
  }

  const before = released()
  const late = lastTurn()
  answers['home.read'] = () => new Promise(() => {})
  host.slot({ slotId: 'project-home', projectKey: TWO, resourceId: 'home' })
  await vi.waitFor(() => expect(released()).toBe(before + 1))
  give({ delivery: 'verified', revision: 2 }, late)
  await vi.waitFor(() =>
    expect(sent('home.read').some(({ projectKey }) => projectKey === TWO)).toBe(true)
  )
  expect(find('#home').textContent).not.toMatch(/Running|Finished|Release/)
})

it('keeps following through a redraw of the pins, and keeps the note when access is lost', async () => {
  await openHome()
  scroll(true)
  give({ delivery: 'running' })
  await phase('live')
  const node = livePart()
  press('Arrange pins')
  expect(livePart()).toBe(node)
  expect(sent('live.release')).toEqual([])

  lastTurn().fail(new Error('scope_denied'))
  await phase('unavailable')
  expect(livePart().textContent).toContain("Its plugin is off or doesn't share this here.")
  expect(livePart().textContent).not.toMatch(/Running|stages done/)
  expect(row('Release').textContent).toContain('Why it is pinned')
  expect(find('#handoff').textContent).toContain('Watch the cutover')
})

it.each<[string, Delivery, string]>([
  ['has a word that this version does not know', { delivery: 'shipped' }, "Can't tell"],
  ['says nothing about its delivery', {}, "Can't tell"],
  ['may not show the costs', { delivery: 'running', missing: ['cost'] }, 'Costs: not shared here'],
  [
    'left out something else',
    { delivery: 'running', missing: ['progress'] },
    'Missing here: progress'
  ]
])('says so when a run %s', async (_case, state, expected) => {
  await openHome()
  scroll(true)
  give(state)
  await phase('live')
  expect(livePart().textContent).toContain(expected)
  if (state.delivery !== 'running') {
    expect(livePart().textContent).not.toMatch(/Running|Finished/)
  }
})

it('says that a run may be out of date when its source stops answering', async () => {
  await openHome()
  scroll(true)
  give({ delivery: 'running', health: { state: 'unreachable', reason: null } })
  await phase('stale')
  expect(livePart().textContent).toContain('It may be out of date.')
})

it('reads once where it can’t follow, and says that a refresh is needed', async () => {
  await openHome()
  scroll(true)
  refuse('too_many_subscriptions')
  await phase('once')
  expect(livePart().textContent).toContain("This can't update by itself now.")
  expect(livePart().textContent).toContain('Running')
  expect(sent('live.read')).toHaveLength(1)

  press('Refresh Release')
  await vi.waitFor(() => expect(turns).toHaveLength(2))
  give({ delivery: 'stopped' })
  await phase('live')
  expect(livePart().textContent).toContain('Stopped')
})

it('drops what it read once when the source may not be read any more', async () => {
  await openHome()
  scroll(true)
  refuse('too_many_subscriptions')
  await phase('once')
  scroll(false)
  answers['live.read'] = () => ok({ status: 'unavailable', reason: 'not_enabled', at: NOW })
  scroll(true)
  refuse('not_enabled')
  await phase('unavailable')
  expect(livePart().textContent).not.toMatch(/Running|stages done/)
})

it('shows no state for a version that it can’t read', async () => {
  answers['live.read'] = () => ok({ status: 'unavailable', reason: 'unsupported_version', at: NOW })
  await openHome()
  scroll(true)
  refuse('unsupported_version')
  await phase('unavailable')
  expect(livePart().textContent).toContain("This version can't be shown here.")
  expect(livePart().textContent).not.toMatch(/Running|Finished/)
})

it('stops updating when the user turns it off, and still reads when asked', async () => {
  await openHome()
  scroll(true)
  give({ delivery: 'running' })
  await phase('live')
  press('Keep pins updated')
  await phase('once')
  expect(livePart().textContent).toContain('Updates are off.')
  expect(sent('home.layout')).toMatchObject([
    { layout: { compact: false, collapsed: [], updates: 'off' } }
  ])
  expect(sent('live.release')).toHaveLength(1)
  const asked = turns.length

  layout = { compact: false, collapsed: [], updates: 'off' }
  await openHome()
  scroll(true)
  await phase('once')
  expect(turns).toHaveLength(asked)
  press('Refresh Release')
  await vi.waitFor(() => expect(sent('live.read')).toHaveLength(3))
  expect(turns).toHaveLength(asked)
})

const opened = (answer: object) => () => ok({ ...answer, at: NOW, expiresAt: NOW + 300_000 })

it('draws a reviewed view, reads it again when its source changes and drops what is denied', async () => {
  pins = [pin('Release', view)]
  answers['live.view'] = opened(PINNED_VIEW.granted)
  await openHome()
  scroll(true)
  await vi.waitFor(() => expect(livePart().textContent).toContain('$1.20'))
  expect(sent('live.view')).toEqual([{ projectKey: ONE, id: 'Release' }])
  expect(livePart().querySelectorAll('tbody tr')).toHaveLength(2)
  expect(livePart().textContent).toContain('View version 1')

  answers['live.view'] = opened(PINNED_VIEW.revoked)
  give({ delivery: 'running', missing: ['cost'] })
  await vi.waitFor(() => expect(livePart().textContent).not.toContain('$1.20'), 3_000)
  expect(livePart().textContent).toContain('Not shared here: cost.micros')
  expect(livePart().textContent).toContain('1 / 2')

  answers['live.view'] = opened(PINNED_VIEW.removed)
  give({ delivery: 'running', revision: 2, missing: ['cost'] })
  await vi.waitFor(() => expect(livePart().dataset.live).toBe('unavailable'), 3_000)
  expect(livePart().textContent).toContain('This view was removed')
  expect(livePart().textContent).not.toContain('1 / 2')
  expect(row('Release').textContent).toContain('Why it is pinned')
  expect(sent('live.release')).toHaveLength(1)
})

it('finds out that a live view was removed when the home is refreshed', async () => {
  pins = [pin('Release', view)]
  answers['live.view'] = opened(PINNED_VIEW.granted)
  await openHome()
  scroll(true)
  await vi.waitFor(() => expect(turns).toHaveLength(1))
  give({ delivery: 'running' })
  // Its source just told that it is there, which opens the view one more time.
  await vi.waitFor(() => expect(sent('live.view')).toHaveLength(2), 3_000)
  await phase('live')

  answers['live.view'] = opened(PINNED_VIEW.removed)
  press('Refresh')
  await phase('unavailable')
  expect(livePart().textContent).toContain('This view was removed')
  expect(livePart().textContent).not.toContain('$1.20')
  expect(row('Release').textContent).toContain('Why it is pinned')
})

it('opens a view again when a new session loses the answer', async () => {
  pins = [pin('Release', view)]
  answers['live.view'] = () => new Promise(() => {})
  await openHome()
  scroll(true)
  expect(sent('live.view')).toHaveLength(1)
  answers['live.view'] = opened(PINNED_VIEW.granted)
  tellPanel('resync')
  await vi.waitFor(() => expect(livePart().textContent).toContain('$1.20'))
})

it('says in the compact layout that the source of a view may be out of date', async () => {
  pins = [pin('Release', view)]
  layout = { compact: true, collapsed: [], updates: 'off' }
  const { sources } = PINNED_VIEW.granted
  answers['live.view'] = opened({
    ...PINNED_VIEW.granted,
    sources: sources.map((source) => ({ ...source, state: 'stale' }))
  })
  await openHome()
  scroll(true)
  await phase('once')
  // The compact layout hides the other notes.
  expect(livePart().querySelector('[data-coverage]')?.textContent).toContain('May be out of date')
})
