// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown>
type View = { capture: () => unknown; restore: (value: unknown) => void }

const host = vi.hoisted(() => {
  const view: View = { capture: () => null, restore: () => {} }
  return { view, invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>() }
})
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: () => {},
  onPanelResync: () => {},
  onPanelHidden: () => {},
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: (_version: number, capture: View['capture'], restore: View['restore']) => {
    host.view = { capture, restore }
  }
}))

const APP = 'project:one'
const MAIN = 'worktree:app::/work/app'
const OTHER = 'worktree:app::/work/other'
const ok = (value: object) => ({ ok: true, value })
const refused = (code: string) => ({ ok: false, code, message: '' })
const entry = (id: string, label: string, more: object = {}) => ({
  id,
  revision: 1,
  visibility: 'agents',
  source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
  user: { label },
  guidance: null,
  pinnedAt: null,
  binding: { revision: 1, sourceRevision: null, boundAt: 1 },
  ...more
})
const NOTES = { source: { kind: 'snippet', name: 'Notes', text: 'Ship on Monday' } }
const listed = (items: object[], starts: object[] = []) =>
  ok({
    items,
    placements: [],
    associations: [],
    inherited: [],
    starts,
    health: [],
    nextCursor: null
  })
const options = {
  targets: { task: null, investigation: null, loop: null, workstream: null },
  workspaces: [
    { id: MAIN, kind: 'worktree', name: 'main', disabled: null },
    { id: OTHER, kind: 'worktree', name: 'other', disabled: null }
  ],
  workspaceId: MAIN,
  agents: [
    { id: 'codex', label: 'Codex', isDefault: false, surface: 'chat', permissionMode: 'ask' },
    { id: 'claude', label: 'Claude', isDefault: true, surface: 'chat', permissionMode: 'ask' }
  ],
  coordinators: [
    { id: 'claude', label: 'Claude', isDefault: true, surface: 'terminal', permissionMode: 'plan' }
  ],
  investigation: null
}
const reviewed = (more: object = {}) => ({
  target: 'task',
  goal: 'Fix the login page',
  workspace: { id: MAIN, name: 'main' },
  agent: 'claude',
  surface: 'chat',
  permissionMode: 'full-access',
  workerLimit: null,
  title: 'Fix the login page',
  prompt: 'Fix the login page\n{"id":"a"}',
  resources: [
    {
      id: 'a',
      revision: 3,
      bindingRevision: 1,
      title: 'Guide',
      includedText: null,
      health: { state: 'available', reason: null, observedRevision: null }
    }
  ],
  ...more
})
const planned = (more: object = {}) => ({
  id: 'one',
  target: 'task',
  placeName: 'main',
  state: 'draft',
  worker: null,
  instructions: null,
  sentAt: null,
  createdAt: 1,
  updatedAt: 1,
  summary: 'Fix the login page',
  digest: 'digest-one',
  expiresAt: 2,
  reason: null,
  reference: null,
  canSend: true,
  preview: reviewed(),
  ...more
})
const settledStart = (more: object = {}) =>
  planned({ sentAt: 2, updatedAt: 2, canSend: false, preview: null, ...more })
const startedAgent = settledStart({ state: 'applied', worker: 'started', reference: 'session-1' })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const control = <T extends HTMLElement = HTMLButtonElement>(name: string) =>
  find<T>(`#start [data-control="${name}"]`)
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!
    .click()
const labels = (selector: string) =>
  [...document.querySelectorAll(`${selector} button`)].map(({ textContent }) => textContent)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const said = () => find('#feedback').textContent
const statuses = () =>
  [...document.querySelectorAll('[data-status]')].map(({ textContent }) => textContent)
const settled = () => vi.waitFor(() => expect(find('main').hasAttribute('aria-busy')).toBe(false))

let canEdit: boolean
let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}
async function openStart() {
  await openPanel()
  press('Start work')
  await vi.waitFor(() => expect(control('preview').disabled).toBe(false))
}
function setGoal(text: string) {
  const goal = control<HTMLTextAreaElement>('goal')
  goal.value = text
  goal.dispatchEvent(new Event('input'))
}
async function previewWork() {
  await openStart()
  control('use-a').click()
  setGoal('Fix the login page')
  control('preview').click()
  await vi.waitFor(() => expect(control('confirm')).not.toBeNull())
}

beforeEach(() => {
  canEdit = true
  answers = {
    'resources.list': () => listed([entry('a', 'Guide'), entry('b', 'Notes', NOTES)]),
    'collections.list': () => ok({ items: [], workstreams: [], attention: 0 }),
    'starts.options': () => ok(options),
    'starts.list': () => ok({ items: [], nextCursor: null }),
    'starts.plan': () => ok(planned())
  }
  const projects = [{ key: APP, label: 'App', group: null, kind: 'project' }]
  host.invoke
    .mockReset()
    .mockImplementation(async (command, input) =>
      command === 'panel.projects' ? { canEdit, projects } : answers[command]!(input)
    )
})
afterEach(() => {
  vi.useRealTimers()
})

it('says why something cannot be used and lets agents use a resource from there', async () => {
  const people = entry('b', 'Notes', { ...NOTES, visibility: 'people' })
  const elsewhere = {
    kind: 'workspace-path',
    name: 'plan.md',
    workspaceKey: OTHER,
    path: 'plan.md',
    item: 'file'
  }
  answers['resources.list'] = () =>
    listed([entry('a', 'Guide'), people, entry('c', 'Plan', { source: elsewhere })])
  answers['starts.options'] = () =>
    ok({
      ...options,
      targets: { ...options.targets, investigation: 'no_claude', workstream: 'not_enabled' }
    })
  answers['resources.share'] = () =>
    ok({ status: 'shared', entry: { ...people, visibility: 'agents', revision: 2 } })
  await openStart()
  const reason = (name: string) =>
    document.getElementById(control(name).getAttribute('aria-describedby')!)?.textContent
  expect(['use-b', 'use-c', 'target-investigation', 'target-workstream'].map(reason)).toEqual([
    'Only people can use this. Choose Let agents use this first.',
    'This file is in other. Start there, or save the project file.',
    "This needs Claude, which wasn't found on this Mac.",
    'Turn on Workstreams to use this.'
  ])
  expect(control('use-b').disabled).toBe(true)

  control('share-b').click()
  await vi.waitFor(() => expect(control('use-b').disabled).toBe(false))
  expect(sent('resources.share')).toMatchObject([
    { id: 'b', expectedRevision: 1, visibility: 'agents' }
  ])
  expect(document.activeElement).toBe(control('use-b'))
})

it('sends a reviewed start once, however often it is pressed, and opens what it became', async () => {
  const reply = Promise.withResolvers<unknown>()
  answers['starts.confirm'] = () => reply.promise
  answers['home.open'] = () => ok({ opened: true, state: 'available' })
  await openStart()
  control('preview').click()
  expect(said()).toBe('Choose at least one resource.')
  control('use-a').click()
  control('use-b').click()
  control('text-b').click()
  setGoal('Fix the login page')
  control('preview').click()
  await vi.waitFor(() => expect(control('confirm')).not.toBeNull())
  expect(sent('starts.plan')).toEqual([
    {
      projectKey: APP,
      target: 'task',
      goal: 'Fix the login page',
      workspaceId: MAIN,
      agent: 'claude',
      resources: [
        { id: 'a', includeText: false },
        { id: 'b', includeText: true }
      ]
    }
  ])
  expect(document.activeElement?.textContent).toBe('Preview')
  const review = find('#start').textContent
  expect(review).toContain("Full access: it won't ask before it runs commands or changes files.")
  expect(review).toContain('Starts one agent in main.')
  expect(find('#start [role="region"]').textContent).toBe(reviewed().prompt)
  expect(sent('starts.confirm')).toEqual([])

  control('confirm').click()
  control('confirm').click()
  expect(said()).toBe('Asked to start. Waiting for an answer.')
  reply.resolve(ok(startedAgent))
  await vi.waitFor(() => expect(statuses()).toEqual(['Agent started.']))
  expect(sent('starts.confirm')).toEqual([{ projectKey: APP, id: 'one', digest: 'digest-one' }])
  expect(document.activeElement).toBe(find('[data-start="one"]'))
  expect(control<HTMLTextAreaElement>('goal').value).toBe('')

  press('Open: Fix the login page')
  await vi.waitFor(() =>
    expect(sent('home.open')).toMatchObject([{ item: { kind: 'session', id: 'session-1' } }])
  )
})

it('looks a start up by itself when its answer is lost, and never sends it again', async () => {
  answers['starts.confirm'] = () => {
    throw new Error('timed out')
  }
  let found = settledStart({ state: 'sending' })
  answers['starts.check'] = () => ok(found)
  await previewWork()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  control('confirm').click()
  await vi.advanceTimersByTimeAsync(4_999)
  expect(statuses()).toEqual(['Asked to start. Waiting for an answer.'])
  expect(find('#feedback').getAttribute('role')).toBe('status')
  expect(sent('starts.check')).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(sent('starts.check')).toEqual([{ projectKey: APP, id: 'one' }])
  found = startedAgent
  await vi.advanceTimersByTimeAsync(5_000)
  expect(statuses()).toEqual(['Agent started.'])
  expect(said()).toBe('Agent started.')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(sent('starts.check')).toHaveLength(2)
  expect(sent('starts.confirm')).toHaveLength(1)
})

it('looks a loop up for as long as New loop can start it', async () => {
  const opened = {
    state: 'opened',
    target: 'loop',
    canSend: true,
    expiresAt: Date.now() + 30 * 60_000
  }
  let found = settledStart(opened)
  answers['starts.confirm'] = () => ok(found)
  answers['starts.check'] = () => ok(found)
  await previewWork()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  control('confirm').click()
  await vi.advanceTimersByTimeAsync(25 * 60_000)
  expect(statuses()).toEqual(['Sent to New loop. Not started.'])
  found = settledStart({ ...opened, state: 'applied', worker: 'started', reference: 'loop-1' })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(statuses()).toEqual(['Loop started.'])
  expect(sent('starts.confirm')).toHaveLength(1)
})

it('stops looking a loop up once its preview is too old to start', async () => {
  const opened = settledStart({
    state: 'opened',
    target: 'loop',
    canSend: true,
    expiresAt: Date.now() + 30 * 60_000
  })
  answers['starts.confirm'] = () => ok(opened)
  answers['starts.check'] = () => ok(opened)
  await previewWork()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  control('confirm').click()
  await vi.advanceTimersByTimeAsync(31 * 60_000)
  const looks = sent('starts.check').length
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(sent('starts.check')).toHaveLength(looks)
})

it('keeps a draft for a preset tied to its entry when it is edited', async () => {
  const preset = { runId: 'run_one', stepId: 'step_agent' }
  answers['starts.list'] = () => ok({ items: [planned({ preset })], nextCursor: null })
  await openStart()
  press('Preview: Fix the login page')
  await vi.waitFor(() => expect(control('confirm')).not.toBeNull())
  control('edit').click()
  await vi.waitFor(() => expect(control('preview').disabled).toBe(false))
  expect(find('#start select')).toBeNull()
  control('preview').click()
  await vi.waitFor(() =>
    expect(sent('starts.plan')).toMatchObject([
      { preset, target: 'task', workspaceId: MAIN, agent: 'claude' }
    ])
  )
})

it('goes back to the choices when something changed after the preview', async () => {
  answers['starts.confirm'] = () => refused('start_changed')
  await previewWork()
  control('confirm').click()
  await vi.waitFor(() =>
    expect(said()).toBe('Something changed after you reviewed this. Preview it again.')
  )
  expect(document.querySelector('#start [data-control="confirm"]')).toBeNull()
  expect(control<HTMLInputElement>('use-a').checked).toBe(true)
  expect(control<HTMLTextAreaElement>('goal').value).toBe('Fix the login page')
  expect(statuses()).toEqual(['Canceled. Nothing was started.'])
})

it('only says that something started when its owner confirmed it', async () => {
  const known: [object, string][] = [
    [{ state: 'draft' }, 'Draft. Nothing was started.'],
    [{ state: 'sending' }, 'Asked to start. Waiting for an answer.'],
    [{ state: 'unknown' }, 'Not known whether this started. Check before you start it again.'],
    [{ state: 'opened', target: 'loop' }, 'Sent to New loop. Not started.'],
    [{ state: 'not_found' }, "It wasn't started."],
    [
      { state: 'refused', reason: 'worker_cap_reached' },
      'Not started. The limit for agents was reached.'
    ],
    [{ state: 'canceled' }, 'Canceled. Nothing was started.'],
    [
      { state: 'applied', worker: 'started', instructions: 'missed' },
      "Agent started, but it didn't get its instructions."
    ],
    [
      { state: 'applied', worker: 'stopped' },
      'Agent started, then Quirky stopped it because access changed.'
    ],
    [
      { state: 'applied', target: 'workstream', worker: 'pending' },
      "Workstream created. Its coordinator hasn't been confirmed."
    ],
    [
      { state: 'applied', target: 'workstream', worker: 'not_started' },
      "Workstream created. Its coordinator didn't start."
    ]
  ]
  const items = known.map(([more], index) => settledStart({ id: `s${index}`, ...more }))
  answers['starts.list'] = () => ok({ items, nextCursor: null })
  answers['starts.check'] = ({ id }) => ok(items.find((start) => start.id === id)!)
  await openStart()
  await vi.waitFor(() => expect(statuses()).toEqual(known.map(([, text]) => text)))
})

it('sends a draft to New loop again, but shows it first when it was never received', async () => {
  const opened = settledStart({ state: 'opened', target: 'loop', canSend: true })
  const lost = settledStart({
    id: 'two',
    state: 'not_found',
    canSend: true,
    preview: reviewed({ agent: 'codex', permissionMode: 'ask' })
  })
  answers['starts.list'] = () => ok({ items: [opened, lost], nextCursor: null })
  answers['starts.check'] = () => ok(opened)
  answers['starts.confirm'] = ({ id }) => ok(id === 'one' ? opened : { ...startedAgent, id })
  await openStart()
  await vi.waitFor(() => expect(statuses()).toHaveLength(2))
  press('Open again: Fix the login page')
  await vi.waitFor(() => expect(sent('starts.confirm')).toHaveLength(1))
  await vi.waitFor(() => expect(said()).toBe('Sent to New loop. Not started.'))

  press('Send again: Fix the login page')
  expect(sent('starts.confirm')).toHaveLength(1)
  expect(find('#start').textContent).toContain(
    'In its workspace it can run commands and change files without asking.'
  )
  expect(control('confirm').textContent).toBe('Send again')
  control('confirm').click()
  await vi.waitFor(() => expect(statuses()).toContain('Agent started.'))
  expect(sent('starts.confirm').map(({ id }) => id)).toEqual(['one', 'two'])
})

it('shows a paired device what was started, without a way to start or change it', async () => {
  canEdit = false
  answers['resources.list'] = () => listed([entry('a', 'Guide')])
  const { id, target, placeName, state, worker, instructions, sentAt, createdAt, updatedAt } =
    startedAgent
  const visible = { id, target, placeName, state, worker, instructions, sentAt, createdAt }
  answers['starts.list'] = () =>
    ok({
      items: [
        { ...visible, updatedAt },
        { ...visible, updatedAt, id: 'two', state: 'sending', worker: null }
      ],
      nextCursor: null
    })
  await openPanel()
  press('Started work')
  await vi.waitFor(() =>
    expect(statuses()).toEqual(['Agent started.', 'Asked to start. Waiting for an answer.'])
  )
  expect(find('[data-start="one"] strong').textContent).toBe('Task')
  expect(labels('#start')).toEqual([])
  expect(find('#start').textContent).toContain('Start work on the computer that has this project.')
  expect(sent('starts.options')).toEqual([])
  expect(sent('starts.check')).toEqual([])
})

it('names what was started from a resource and opens it, except for a loop', async () => {
  const start = (kind: string, id: string) => ({ resourceId: 'a', kind, id, name: 'main' })
  answers['resources.list'] = () =>
    listed([entry('a', 'Guide')], [start('session', 's1'), start('loop', 'l1')])
  answers['home.open'] = () => ok({ opened: false, state: 'missing' })
  await openPanel()
  expect(find('[data-started]').textContent).toBe('Used in Agent in main Loop in main')
  expect(labels('[data-started]')).toEqual(['Agent in main'])
  press('Agent in main')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(sent('home.open')).toEqual([{ projectKey: APP, item: { kind: 'session', id: 's1' } }])
})

it('keeps what was typed until it is started or canceled, also when the panel reloads', async () => {
  await openStart()
  control('use-a').click()
  setGoal('Fix the login page')
  press('Project home')
  expect(said()).toBe('Start or cancel the work you are preparing first.')
  const view = host.view.capture()
  await openPanel()
  host.view.restore(view)
  await vi.waitFor(() => expect(control('use-a')).not.toBeNull())
  expect(control<HTMLInputElement>('use-a').checked).toBe(true)
  expect(control<HTMLTextAreaElement>('goal').value).toBe('Fix the login page')
})

it('shows nothing that was started once the project can no longer be read', async () => {
  answers['starts.list'] = () => ok({ items: [startedAgent], nextCursor: null })
  await openStart()
  await vi.waitFor(() => expect(statuses()).toEqual(['Agent started.']))
  answers['starts.list'] = () => {
    throw new Error('revoked')
  }
  press('Refresh')
  await vi.waitFor(() => expect(statuses()).toEqual([]))
})
