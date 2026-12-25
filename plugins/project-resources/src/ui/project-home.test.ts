// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown> & { projectKey: string }
type Target = { slotId: string; projectKey: string; resourceId?: string }

const host = vi.hoisted(() => ({
  slot: (_target: Target) => {},
  capture: (): unknown => null,
  restore: (_view: unknown) => {},
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: () => {},
  onPanelResync: () => {},
  onPanelHidden: () => {},
  onPanelShown: () => {},
  onPanelSlot: (handler: typeof host.slot) => {
    host.slot = handler
  },
  registerView: (_version: number, capture: () => unknown, restore: (view: unknown) => void) => {
    Object.assign(host, { capture, restore })
  }
}))

const ONE = 'project:one'
const TWO = 'folder:two'
const ok = (value: object) => ({ ok: true, value })
const pin = (id: string, shelf = 'pins') => ({
  entry: {
    id,
    revision: 1,
    source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
    user: { label: id },
    guidance: null,
    excerpt: null,
    pinnedAt: 1,
    binding: { revision: 1, sourceRevision: null, boundAt: 1 }
  },
  shelf
})
const note = (nextStep: string | null, revision = 1) => ({
  lastOutcome: null,
  nextStep,
  revision,
  editedAt: nextStep === null ? null : 1
})
const page = (pins: ReturnType<typeof pin>[], more: object = {}) =>
  ok({
    note: note(null),
    layout: { compact: false, collapsed: [] },
    order: { revision: 1 },
    pins: { items: pins, health: [], total: pins.length, nextCursor: null },
    ...more
  })
const section = (items: object[], more: object = {}) =>
  ok({ state: 'ready', checkedAt: 1, items, total: items.length, ...more })
const decision = { id: 'ask', title: 'Merge the cutover?', from: 'Cutover', since: 1 }
const verifiedRun = (validUntil: number) => ({
  id: 'run_1',
  name: 'Ship it',
  status: 'completed',
  startedAt: 1,
  finishedAt: 2,
  outputs: [{ id: 'run_1:a', name: 'summary.md' }],
  outputCount: 1,
  verification: { state: 'verified', verified: 2, required: 2, validUntil }
})

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )!
const press = (name: string) => button(name).click()
const part = (name: string) => find(`[data-part="${name}"]`)
const pinsIn = (shelf: string) =>
  [...part(shelf).querySelectorAll('li a')].map(({ textContent }) => textContent)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const settled = () => vi.waitFor(() => expect(find('main').hasAttribute('aria-busy')).toBe(false))
function type(control: string, text: string) {
  const input = find<HTMLTextAreaElement>(`#handoff [data-control="${control}"]`)
  input.value = text
  input.dispatchEvent(new Event('input'))
}
const saveNote = () => find<HTMLButtonElement>('#handoff [data-control="save-note"]').click()
/** An answer that waits until the test gives it. */
function held() {
  let answer = (_reply: unknown) => {}
  const reply = new Promise((resolve) => {
    answer = resolve
  })
  return { reply, answer }
}

let canEdit: boolean
let answers: Record<string, (input: Input) => unknown>
/** What each owner says, by section. */
let owners: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
}
async function openHome(projectKey = ONE) {
  await openPanel()
  host.slot({ slotId: 'project-home', projectKey, resourceId: 'home' })
  await vi.waitFor(() => expect(find('#home').hidden).toBe(false))
  await settled()
}

beforeEach(() => {
  canEdit = true
  owners = {}
  answers = {
    'panel.projects': () => ({
      canEdit,
      projects: [
        { key: ONE, label: 'App', group: null, kind: 'project' },
        { key: TWO, label: 'Notes', group: null, kind: 'folder' }
      ]
    }),
    'home.read': () => page([pin('Plan'), pin('Guide', 'documentation')]),
    'home.section': (input) => owners[String(input.section)]?.(input) ?? section([]),
    'home.layout': ({ layout }) => ok({ status: 'updated', layout })
  }
  host.invoke.mockReset().mockImplementation(async (command, request) => answers[command](request))
})

it('shows the pins at once and asks at most two slow owners at a time', async () => {
  const waiting = [held(), held()]
  owners = { decisions: () => waiting[0].reply, workstreams: () => waiting[1].reply }
  await openHome()
  expect(pinsIn('pins')).toEqual(['Plan'])
  expect(pinsIn('documentation')).toEqual(['Guide'])
  expect(part('decisions').textContent).toContain('Checking…')
  expect(sent('home.section').map((input) => input.section)).toEqual(['decisions', 'workstreams'])

  waiting[0].answer(section([decision]))
  await vi.waitFor(() => expect(sent('home.section')).toHaveLength(4))
  expect(part('decisions').textContent).toContain('Merge the cutover?')
  expect(part('workstreams').textContent).toContain('Checking…')
})

it('drops what an owner of another project answers late', async () => {
  const late = held()
  owners = {
    decisions: ({ projectKey }) => (projectKey === ONE ? late.reply : section([])),
    workstreams: ({ projectKey }) => (projectKey === ONE ? late.reply : section([]))
  }
  await openHome()
  answers['home.read'] = () => page([pin('Notebook')])
  host.slot({ slotId: 'project-home', projectKey: TWO, resourceId: 'home' })
  await vi.waitFor(() => expect(pinsIn('pins')).toEqual(['Notebook']))
  late.answer(section([decision]))
  await vi.waitFor(() =>
    expect(sent('home.section').filter(({ projectKey }) => projectKey === TWO)).toHaveLength(4)
  )
  await vi.waitFor(() =>
    expect(part('decisions').textContent).toContain('Nothing is waiting for you.')
  )
  expect(find('#home').textContent).not.toContain('Merge the cutover?')
  // Those that were still waiting for their turn are never sent.
  expect(sent('home.section').filter(({ projectKey }) => projectKey === ONE)).toHaveLength(2)
})

it('replaces an earlier success with nothing when its owner stops answering', async () => {
  owners = { runs: () => section([verifiedRun(Date.now() + 60_000)]) }
  await openHome()
  await vi.waitFor(() => expect(find('[data-verification="verified"]')).not.toBeNull())
  expect(part('runs').textContent).toContain('Outputs created: 1')
  expect(part('runs').textContent).toContain('Finished')

  owners = { runs: () => Promise.reject(new Error('timed_out')) }
  press('Refresh')
  await vi.waitFor(() => expect(part('runs').textContent).toContain('Not available.'))
  expect(find('[data-verification]')).toBeNull()
  expect(part('runs').textContent).not.toContain('Finished')
  expect(pinsIn('pins')).toEqual(['Plan'])

  owners = { runs: () => Promise.reject(new Error('scope_denied')) }
  let reads = 0
  answers['home.read'] = () => {
    reads += 1
    return reads === 1 ? page([pin('Plan')]) : Promise.reject(new Error('scope_denied'))
  }
  press('Refresh')
  await vi.waitFor(() => expect(find('#home').hidden).toBe(true))
  expect(find('#home').textContent).not.toContain('Plan')
  expect(find('#feedback').getAttribute('role')).toBe('alert')
})

it('stops calling a run verified once that is no longer known', async () => {
  owners = { runs: () => section([verifiedRun(Date.now() + 500)]) }
  await openHome()
  await vi.waitFor(() => expect(find('[data-verification="verified"]')).not.toBeNull())
  await vi.waitFor(() => expect(find('[data-verification="past"]')).not.toBeNull(), 3_000)
  expect(part('runs').textContent).not.toContain('Verified:')
})

it('stops calling a run verified even if the timer for it fires a moment early', async () => {
  const end = Date.now() + 500
  owners = { runs: () => section([verifiedRun(end)]) }
  await openHome()
  await vi.waitFor(() => expect(find('[data-verification="verified"]')).not.toBeNull())
  const clock = vi
    .spyOn(Date, 'now')
    .mockReturnValueOnce(end - 1)
    .mockReturnValue(end)
  try {
    await vi.waitFor(() => expect(find('[data-verification="past"]')).not.toBeNull(), 3_000)
  } finally {
    clock.mockRestore()
  }
})

it('tells an empty owner from one that is off or only partly known', async () => {
  owners = {
    workstreams: () => section([], { state: 'unavailable' }),
    sessions: () =>
      section(
        [{ id: 's', title: 'Fix login', agent: null, workspaceName: 'main', state: 'idle' }],
        {
          state: 'partial',
          total: 12
        }
      )
  }
  await openHome()
  await vi.waitFor(() => expect(part('runs').textContent).toContain('No pipeline has run here.'))
  expect(part('workstreams').textContent).toContain('Workstreams is off')
  expect(part('workstreams').textContent).not.toContain('No open Workstreams.')
  expect(part('sessions').textContent).toContain('it may not be complete')
  expect(part('sessions').textContent).toContain('1 of 12 shown')
  expect(part('sessions').textContent).toContain('Checked ')
})

it('opens a decision once however often it is pressed', async () => {
  const opened = held()
  owners = { decisions: () => section([decision]) }
  answers['home.open'] = () => opened.reply
  await openHome()
  await vi.waitFor(() => expect(button('Open Merge the cutover?')).toBeDefined())
  press('Open Merge the cutover?')
  press('Open Merge the cutover?')
  expect(sent('home.open')).toEqual([{ projectKey: ONE, item: { kind: 'decision', id: 'ask' } }])

  owners = {}
  opened.answer(ok({ opened: false, state: 'missing' }))
  await vi.waitFor(() =>
    expect(part('decisions').textContent).toContain('Nothing is waiting for you.')
  )
  expect(find('#feedback').textContent).toBe("This isn't there any more.")
})

it('moves a pin within its shelf and keeps the keyboard on it', async () => {
  let order = [pin('Plan'), pin('Guide', 'documentation'), pin('Budget')]
  answers['home.read'] = () => page(order, { order: { revision: 7 } })
  answers['home.arrange'] = () => {
    order = [pin('Budget'), pin('Plan'), pin('Guide', 'documentation')]
    return ok({ status: 'moved', order: { revision: 8 } })
  }
  await openHome()
  expect(button('Move Budget up')).toBeUndefined()
  press('Arrange pins')
  button('Move Budget up').focus()
  press('Move Budget up')
  await vi.waitFor(() => expect(pinsIn('pins')).toEqual(['Budget', 'Plan']))
  expect(sent('home.arrange')).toMatchObject([
    { projectKey: ONE, id: 'Budget', expectedRevision: 7, after: null }
  ])
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Moved.'))
  expect(document.activeElement).toBe(button('Move Budget down'))

  press('Move Budget down')
  await vi.waitFor(() => expect(sent('home.arrange')).toHaveLength(2))
  expect(sent('home.arrange')[1]).toMatchObject({ id: 'Budget', after: 'Plan' })
})

it('loads more pins to move one past the end of what is shown', async () => {
  answers['home.read'] = ({ cursor }) =>
    page(cursor ? [pin('Budget')] : [pin('Plan')], {
      pins: {
        items: cursor ? [pin('Budget')] : [pin('Plan')],
        health: [],
        total: 2,
        nextCursor: cursor ? null : 'next'
      }
    })
  answers['home.arrange'] = () => ok({ status: 'moved', order: { revision: 2 } })
  await openHome()
  expect(button('Load more pins (1 of 2 shown)').hidden).toBe(false)
  press('Arrange pins')
  press('Move Plan down')
  await vi.waitFor(() =>
    expect(sent('home.arrange')).toMatchObject([{ id: 'Plan', after: 'Budget' }])
  )
})

it('never lets loading more pins drop a refresh', async () => {
  const pins = { items: [pin('Plan')], health: [], total: 2, nextCursor: 'next' }
  answers['home.read'] = () => page([], { pins })
  await openHome()
  await vi.waitFor(() => expect(sent('home.section')).toHaveLength(4))
  const refreshed = held()
  answers['home.read'] = () => refreshed.reply
  press('Refresh')
  await vi.waitFor(() => expect(sent('home.read')).toHaveLength(2))
  press('Load more pins (1 of 2 shown)')
  refreshed.answer(page([], { pins }))
  await vi.waitFor(() => expect(sent('home.section')).toHaveLength(8))
  expect(find('main').hasAttribute('aria-busy')).toBe(false)
  expect(sent('home.read')).toHaveLength(2)
})

it('keeps an untouched note form open through a refresh, but not once the project is lost', async () => {
  answers['home.read'] = () => page([pin('Plan')], { note: note('Ship it', 2) })
  await openHome()
  press('Edit handoff note')
  press('Refresh')
  await vi.waitFor(() => expect(sent('home.read')).toHaveLength(2))
  await settled()
  expect(document.activeElement).toBe(find('#handoff [data-control="nextStep"]'))

  answers['home.read'] = () => Promise.reject(new Error('scope_denied'))
  press('Refresh')
  await vi.waitFor(() => expect(find('#home').hidden).toBe(true))
  expect(find('#handoff textarea')).toBeNull()
})

it('keeps a typed handoff note through a conflict and never moves it to another project', async () => {
  answers['home.note'] = ({ expectedRevision, nextStep }) => {
    if (expectedRevision === 1) {
      return { ok: false, code: 'revision_conflict', message: '', current: note('Theirs', 2) }
    }
    return ok({ status: 'updated', note: note(String(nextStep), 3) })
  }
  await openHome()
  press('Edit handoff note')
  type('nextStep', 'Mine')
  host.slot({ slotId: 'project-home', projectKey: TWO, resourceId: 'home' })
  expect(find('#feedback').textContent).toBe('Save or cancel the open edit first.')
  const view = JSON.parse(JSON.stringify(host.capture()))

  saveNote()
  await vi.waitFor(() => expect(find('#handoff').textContent).toContain('Theirs'))
  expect(find<HTMLTextAreaElement>('#handoff [data-control="nextStep"]').value).toBe('Mine')
  saveNote()
  await vi.waitFor(() => expect(button('Edit handoff note')).toBeDefined())
  expect(find('#handoff').textContent).toContain('Mine')

  await openPanel()
  host.restore(view)
  await vi.waitFor(() =>
    expect(find<HTMLTextAreaElement>('#handoff [data-control="nextStep"]').value).toBe('Mine')
  )

  answers['panel.projects'] = () => ({
    canEdit,
    projects: [{ key: TWO, label: 'Notes', group: null, kind: 'folder' }]
  })
  await openPanel()
  host.restore(view)
  host.slot({ slotId: 'project-home', projectKey: TWO, resourceId: 'home' })
  await vi.waitFor(() => expect(find('#home').hidden).toBe(false))
  expect(find('#handoff textarea')).toBeNull()
})

it('does not ask for a collapsed part until someone opens it', async () => {
  const layout = { compact: true, collapsed: ['runs', 'sessions'] }
  answers['home.read'] = () => page([pin('Plan')], { layout })
  await openHome()
  expect(find('#home').classList.contains('compact')).toBe(true)
  await vi.waitFor(() =>
    expect(sent('home.section').map((input) => input.section)).toEqual(['decisions', 'workstreams'])
  )
  expect(button('Recent runs and outputs').getAttribute('aria-expanded')).toBe('false')
  press('Recent runs and outputs')
  await vi.waitFor(() => expect(part('runs').textContent).toContain('No pipeline has run here.'))
  expect(sent('home.layout')).toMatchObject([
    { projectKey: ONE, layout: { compact: true, collapsed: ['sessions'] } }
  ])
})

it('only lets a paired device look', async () => {
  canEdit = false
  owners = { decisions: () => section([decision]) }
  await openHome()
  await vi.waitFor(() => expect(part('decisions').textContent).toContain('Merge the cutover?'))
  expect(button('Open Merge the cutover?')).toBeUndefined()
  expect(button('Edit handoff note')).toBeUndefined()
  expect(button('Arrange pins').hidden).toBe(true)
  press('Compact')
  expect(find('#home').classList.contains('compact')).toBe(true)
  expect(sent('home.layout')).toEqual([])
})
