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

const APP = 'project:one'
const MAIN = 'worktree:app::/work/app'
const OTHER = 'worktree:app::/work/other'
const PLACES = [
  { place: MAIN, kind: 'worktree', name: 'main' },
  { place: OTHER, kind: 'worktree', name: 'other' }
]
const ok = (value: object) => ({ ok: true, value })
const refused = (code: string, more: object = {}) => ({ ok: false, code, message: '', ...more })
const entry = (id: string, more: object = {}) => ({
  id,
  revision: 1,
  visibility: 'agents',
  source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
  user: { label: id },
  guidance: null,
  pinnedAt: null,
  binding: { revision: 1, sourceRevision: null, boundAt: 1 },
  ...more
})
const NOTES = { source: { kind: 'snippet', name: 'Notes', text: 'Ship on Monday' } }

const GUIDE = {
  kind: 'resource',
  id: 'step_guide',
  required: true,
  resourceId: 'Guide',
  bindingRevision: 1
}
const PLAN = { ...GUIDE, id: 'step_plan', required: false, resourceId: 'Plan' }
const SERVER = {
  kind: 'terminal',
  id: 'step_server',
  required: false,
  profile: 'default',
  title: 'Server'
}
const AGENT = {
  kind: 'agent',
  id: 'step_agent',
  required: false,
  agent: 'claude',
  target: 'task'
}
const preset = (steps: object[] = [GUIDE, SERVER, AGENT], more: object = {}) => ({
  id: 'review',
  name: 'Review',
  revision: 1,
  definition: { version: 1, steps },
  ...more
})
const entryOf = (step: { kind: string; resourceId?: string }) =>
  step.resourceId ? entry(step.resourceId) : null
const previewRow = (step: typeof GUIDE | typeof SERVER | typeof AGENT, more: object = {}) => ({
  step,
  entry: entryOf(step),
  outcome: step.kind === 'resource' ? 'open' : 'permission',
  reason: null,
  notes: [],
  agentName: step.kind === 'agent' ? 'Claude' : null,
  otherWorkspace: null,
  ...more
})
const previewed = (steps: object[], more: object = {}) => ({
  presetId: 'review',
  name: 'Review',
  workspaceName: 'main',
  neverOpened: false,
  isBlocked: false,
  toOpen: 1,
  steps,
  revision: 1,
  digest: 'digest-one',
  runId: 'run_one',
  ...more
})
const resultRow = (
  step: typeof GUIDE | typeof SERVER | typeof AGENT,
  status: string,
  more: object = {}
) => ({
  step,
  entry: entryOf(step),
  status,
  reason: null,
  canTryAgain: false,
  isTooOld: false,
  start: null,
  ...more
})
const run = (steps: object[], more: object = {}) => ({
  runId: 'run_one',
  presetId: 'review',
  name: 'Review',
  workspaceId: MAIN,
  workspaceName: 'main',
  isCurrent: true,
  isComplete: true,
  canStart: true,
  done: 1,
  total: steps.length,
  steps,
  ...more
})
const OPENED = [resultRow(GUIDE, 'opened'), resultRow(SERVER, 'review'), resultRow(AGENT, 'review')]
const listed = (items: object[]) =>
  ok({
    items,
    placements: [],
    associations: [],
    inherited: [],
    starts: [],
    health: [],
    nextCursor: null
  })
const options = {
  targets: { task: null, investigation: null, loop: null, workstream: null },
  workspaces: PLACES.map(({ place, kind, name }) => ({ id: place, kind, name, disabled: null })),
  workspaceId: MAIN,
  agents: [
    { id: 'codex', label: 'Codex', isDefault: true, surface: 'chat', permissionMode: 'ask' },
    { id: 'claude', label: 'Claude', isDefault: false, surface: 'chat', permissionMode: 'ask' }
  ],
  coordinators: [],
  investigation: null
}

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const presets = () => find('#presets')
const control = <T extends HTMLElement = HTMLButtonElement>(name: string) =>
  find<T>(`#presets [data-control="${name}"]`)
const named = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
const press = (name: string) => named(name)!.click()
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const said = () => find('#feedback').textContent
const progress = () => find('[data-preset-status]').textContent
const statuses = () =>
  [...presets().querySelectorAll('[data-status]')].map(({ textContent }) => textContent)
const names = () =>
  [...presets().querySelectorAll('li[data-step] strong')].map(({ textContent }) => textContent)
function type(name: string, text: string) {
  const input = control<HTMLInputElement>(name)
  input.value = text
  input.dispatchEvent(new Event('input'))
}
function choose(name: string, value: string) {
  const select = control<HTMLSelectElement>(name)
  select.value = value
  select.dispatchEvent(new Event('change'))
}

let canEdit: boolean
let saved: ReturnType<typeof preset>[]
let places: typeof PLACES
let unfinished: object[]
/** Terminals and agents that may still be open. */
let unresolved: object[]
let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
}
async function openHome() {
  await openPanel()
  host.slot({ slotId: 'project-home', projectKey: APP, resourceId: 'home' })
  await vi.waitFor(() => {
    expect(find('#home').hidden).toBe(false)
    expect(presets().textContent).not.toContain('Loading…')
  })
}
async function openPreview() {
  await openHome()
  press('Open preset Review')
  await vi.waitFor(() => expect(statuses()).not.toEqual([]))
}
async function openRun() {
  await openPreview()
  control('preset-open-now').click()
  await vi.waitFor(() => expect(progress()).toContain('ready in main'))
}

beforeEach(() => {
  canEdit = true
  saved = [preset()]
  places = PLACES
  unfinished = []
  unresolved = []
  answers = {
    'panel.projects': () => ({
      canEdit,
      projects: [{ key: APP, label: 'App', group: null, kind: 'project' }]
    }),
    'home.read': () =>
      ok({
        note: { lastOutcome: null, nextStep: null, revision: 1, editedAt: null },
        layout: { compact: false, collapsed: [] },
        order: { revision: 1 },
        pins: { items: [], health: [], total: 0, nextCursor: null }
      }),
    'home.section': () => ok({ state: 'ready', checkedAt: 1, items: [], total: 0 }),
    'collections.list': () => ok({ items: [], workstreams: [], attention: 0 }),
    'resources.list': ({ only }) =>
      listed(
        [entry('Guide'), entry('Plan'), entry('Notes', NOTES)].filter(
          ({ id }) => !only || id === only
        )
      ),
    'starts.options': () => ok(options),
    'starts.list': () => ok({ items: [], nextCursor: null }),
    'presets.list': () =>
      ok({
        items: saved.map(({ id, name, revision, definition }) => ({
          id,
          name,
          revision,
          entries: definition.steps.length
        })),
        places,
        ...(canEdit ? { unfinished } : {})
      }),
    'presets.read': ({ id }) => {
      const found = saved.find((one) => one.id === id)
      return found
        ? ok({ preset: found, entries: [entry('Guide'), entry('Plan')], unresolved })
        : refused('not_found')
    },
    'presets.preview': () =>
      ok(previewed([previewRow(GUIDE), previewRow(SERVER), previewRow(AGENT)])),
    'presets.open': () => ok(run(OPENED)),
    'presets.run': () => ok(run(OPENED))
  }
  host.invoke.mockReset().mockImplementation(async (command, input) => answers[command]!(input))
})

it('opens exactly what was previewed, once, however often it is pressed', async () => {
  const reply = Promise.withResolvers<unknown>()
  answers['presets.open'] = () => reply.promise
  await openPreview()
  expect(statuses()).toEqual(['Will open', 'Needs your permission', 'Needs your permission'])
  expect(presets().textContent).toContain('Agent · Task · Optional')
  expect(presets().textContent).toContain(
    "Opens tabs in main. Your open tabs, edits and layout stay as they are. Setup and startup commands aren't run."
  )
  expect(document.activeElement?.textContent).toBe('Preview of Review')
  expect(control('preset-open-now').textContent).toBe('Open 1 item')
  expect(sent('presets.open')).toEqual([])

  control('preset-open-now').click()
  control('preset-open-now').click()
  expect(progress()).toBe('Opening…')
  reply.resolve(ok(run(OPENED)))
  await vi.waitFor(() => expect(progress()).toBe('1 of 3 ready in main. The tabs are in main.'))
  expect(sent('presets.open')).toEqual([
    {
      projectKey: APP,
      runId: 'run_one',
      presetId: 'review',
      revision: 1,
      place: MAIN,
      digest: 'digest-one'
    }
  ])
  expect(sent('presets.resume')).toEqual([])
  expect(statuses()).toEqual(['Opened', 'Not started', 'Not started'])
})

it('says why nothing can be opened and previews again for another workspace', async () => {
  answers['presets.preview'] = ({ place }) =>
    ok(
      place === MAIN
        ? previewed(
            [
              previewRow(GUIDE, {
                outcome: 'skipped',
                reason: 'other_workspace',
                otherWorkspace: 'other'
              }),
              previewRow(PLAN, { notes: ['rebound', 'unsure'] })
            ],
            { isBlocked: true }
          )
        : previewed([previewRow(GUIDE, { outcome: 'reuse' })], { neverOpened: true, toOpen: 0 })
    )
  await openPreview()
  expect(statuses()).toEqual(['Skipped. This file is in other.', 'Will open'])
  expect(presets().textContent).toContain('Now points to Plan')
  expect(presets().textContent).toContain("Quirky can't tell if this is open")
  expect(control('preset-open-now').disabled).toBe(true)
  expect(find('#preset-problem').textContent).toBe(
    "Guide is required and isn't available. Nothing was opened."
  )

  choose('preset-where', OTHER)
  expect(statuses()).toEqual([])
  await vi.waitFor(() => expect(statuses()).toEqual(['Already open']))
  expect(control('preset-open-now').textContent).toBe('Finish')
  expect(control('preset-open-now').disabled).toBe(true)
  expect(find('#preset-problem').textContent).toBe(
    'Open other once first, so its setup and default tabs come first.'
  )
})

it('asks for a new preview when something changed after it', async () => {
  answers['presets.open'] = () => refused('preset_changed')
  await openPreview()
  control('preset-open-now').click()
  await vi.waitFor(() =>
    expect(said()).toBe('Something changed after you reviewed this. Preview it again.')
  )
  expect(control('preset-open-now')).toBeNull()
  control('preset-look').click()
  await vi.waitFor(() => expect(control('preset-open-now')).not.toBeNull())
  expect(sent('presets.preview')).toHaveLength(2)
  expect(sent('presets.open')).toHaveLength(1)
})

it('looks an opening up when its answer is lost', async () => {
  answers['presets.open'] = () => Promise.reject(new Error('timed_out'))
  await openRun()
  expect(sent('presets.open')).toHaveLength(1)
  expect(sent('presets.run')).toEqual([{ projectKey: APP, runId: 'run_one' }])
})

it('goes on by itself only while that gets further', async () => {
  const waiting = [resultRow(GUIDE, 'opened'), resultRow(PLAN, 'pending')]
  answers['presets.open'] = () => ok(run(waiting, { isComplete: false }))
  answers['presets.resume'] = () => ok(run(waiting, { isComplete: false }))
  await openRun()
  await vi.waitFor(() => expect(sent('presets.resume')).toHaveLength(1))
  await vi.waitFor(() => expect(control('preset-go-on').hasAttribute('aria-disabled')).toBe(false))
  expect(statuses()).toEqual(['Opened', 'Not opened yet'])
  expect(sent('presets.resume')).toHaveLength(1)

  answers['presets.resume'] = () => ok(run([waiting[0], resultRow(PLAN, 'opened')], { done: 2 }))
  control('preset-go-on').click()
  await vi.waitFor(() => expect(statuses()).toEqual(['Opened', 'Opened']))
  expect(control('preset-go-on')).toBeNull()
})

it('starts a terminal only after its own question, once the required entries are open', async () => {
  answers['presets.open'] = () =>
    ok(
      run([resultRow(GUIDE, 'failed', { reason: 'no_answer', canTryAgain: true }), OPENED[1]], {
        canStart: false
      })
    )
  answers['presets.resume'] = () => ok(run(OPENED))
  answers['presets.startTerminal'] = () =>
    ok(run([OPENED[0], resultRow(SERVER, 'started'), OPENED[2]]))
  await openRun()
  expect(statuses()).toEqual(["Didn't open. It didn't answer in time.", 'Not started'])
  expect(control('preset-terminal:step_server').disabled).toBe(true)
  expect(presets().textContent).toContain('Open the required items first.')

  press('Try again: Guide')
  await vi.waitFor(() => expect(control('preset-terminal:step_server').disabled).toBe(false))
  expect(sent('presets.resume')).toEqual([
    { projectKey: APP, runId: 'run_one', stepId: 'step_guide' }
  ])
  press('Start terminal: Server')
  expect(document.activeElement?.getAttribute('aria-label')).toBe(
    "Start a blank terminal in main? Your shell's own startup files run. Quirky runs no command."
  )
  control('preset-terminal-cancel').click()
  expect(document.activeElement).toBe(control('preset-terminal:step_server'))
  expect(sent('presets.startTerminal')).toEqual([])

  press('Start terminal: Server')
  control('preset-terminal-now').click()
  await vi.waitFor(() => expect(statuses()).toContain('Terminal started'))
  expect(sent('presets.startTerminal')).toEqual([
    {
      projectKey: APP,
      runId: 'run_one',
      stepId: 'step_server',
      reviewed: { workspaceId: MAIN, title: 'Server' }
    }
  ])
  expect(document.activeElement).toBe(find('#presets [data-step="step_server"]'))
})

it('offers a moved tab, a lost terminal and an agent only what helps them', async () => {
  const start = {
    id: 'start-one',
    target: 'task',
    state: 'unknown',
    worker: null,
    instructions: null,
    updatedAt: 1,
    summary: 'Fix login',
    reason: null,
    reference: null,
    canSend: false
  }
  const rows = [
    resultRow(GUIDE, 'reused', { reason: 'elsewhere' }),
    resultRow(SERVER, 'unknown', { isTooOld: true }),
    resultRow(AGENT, 'unknown', { start })
  ]
  answers['presets.open'] = () => ok(run(rows, { canStart: false }))
  answers['presets.resume'] = () => ok(run([OPENED[0], ...rows.slice(1)]))
  answers['starts.check'] = () =>
    ok({ ...start, state: 'applied', worker: 'started', reference: 'session-1', updatedAt: 2 })
  await openRun()
  expect(statuses()).toEqual([
    'Already open. This tab now shows another page.',
    "This can't be checked anymore. Open the preset again for a new terminal.",
    'Not known whether this started. Check before you start it again.'
  ])
  expect(named('Try again: Server')).toBeUndefined()

  press('Use this tab: Guide')
  await vi.waitFor(() => expect(statuses()[0]).toBe('Opened'))
  expect(sent('presets.resume')).toEqual([
    { projectKey: APP, runId: 'run_one', stepId: 'step_guide', choice: 'use' }
  ])
  answers['presets.run'] = () => ok(run([OPENED[0], ...rows.slice(1)]))
  press('Check: Fix login')
  await vi.waitFor(() => expect(statuses()[2]).toBe('Agent started.'))
  expect(presets().textContent).not.toContain('running')
})

it('goes on with an opening that was interrupted when someone asks for it', async () => {
  unfinished = [{ runId: 'run_old', presetId: 'review', place: MAIN, workspaceName: 'main' }]
  answers['presets.run'] = () => ok(run([resultRow(GUIDE, 'pending')], { isComplete: false }))
  answers['presets.resume'] = () => ok(run([OPENED[0]]))
  await openHome()
  expect(presets().textContent).toContain("Review didn't finish opening in main.")
  expect(sent('presets.resume')).toEqual([])
  press('Continue opening Review in main')
  await vi.waitFor(() => expect(statuses()).toEqual(['Opened']))
  expect(sent('presets.resume')).toHaveLength(1)
})

it('makes a preset from saved resources, a terminal and an agent', async () => {
  saved = []
  answers['presets.save'] = () => {
    saved = [preset([GUIDE], { name: 'Morning' })]
    return ok({ status: 'created', preset: saved[0] })
  }
  await openHome()
  expect(presets().textContent).toContain(
    'No presets yet. Save the resources and tools you use together.'
  )
  press('New preset')
  control('preset-save').click()
  expect(said()).toBe('Enter a name for the preset.')
  type('preset-name', ' Morning ')
  control('preset-save').click()
  expect(said()).toBe('Add at least one entry.')

  press('Add resource')
  await vi.waitFor(() => expect(control('preset-use:Notes')).not.toBeNull())
  expect(control('preset-use:Notes').disabled).toBe(true)
  expect(document.getElementById('why-preset-use:Notes')?.textContent).toBe(
    "This can't be opened from a preset."
  )
  control('preset-use:Guide').click()
  press('Add terminal')
  await vi.waitFor(() => expect(control('preset-add-agent').disabled).toBe(false))
  press('Add agent')
  expect(names()).toEqual(['Guide', 'Terminal', 'Codex'])

  named('Move Codex up')!.focus()
  press('Move Codex up')
  press('Move Codex up')
  expect(names()).toEqual(['Codex', 'Guide', 'Terminal'])
  // It is first now, so the keyboard goes to the button beside the one that is off.
  expect(document.activeElement).toBe(named('Move Codex down'))
  const agentKey = find('#presets li[data-step]').dataset.step
  choose(`preset-target:${agentKey}`, 'investigation')
  expect(control<HTMLSelectElement>(`preset-agent:${agentKey}`).disabled).toBe(true)
  press('Remove Terminal')
  expect(document.activeElement).toBe(named('Remove Guide'))

  control('preset-save').click()
  await vi.waitFor(() => expect(said()).toBe('Preset saved.'))
  const [input] = sent('presets.save')
  expect(input).toMatchObject({
    name: 'Morning',
    definition: {
      version: 1,
      steps: [
        { kind: 'agent', required: false, agent: 'claude', target: 'investigation' },
        { kind: 'resource', required: false, resourceId: 'Guide', bindingRevision: 1 }
      ]
    }
  })
  // Another way to start it is another entry, so the tab or agent of an earlier one never passes for it.
  expect(JSON.stringify(input)).not.toContain(agentKey)
  expect(input).not.toHaveProperty('id')
  expect(document.activeElement).toBe(named('Open preset Morning'))
})

it('keeps an edited preset through a conflict, a deletion and a reload', async () => {
  answers['presets.save'] = ({ expectedRevision }) =>
    expectedRevision === 1
      ? refused('revision_conflict', { current: preset([GUIDE], { revision: 2 }) })
      : refused('not_found')
  await openHome()
  press('Edit Review')
  await vi.waitFor(() => expect(control('preset-name')).not.toBeNull())
  expect(names()).toEqual(['Guide', 'Server', 'Claude'])
  type('preset-name', 'Mine')
  control('preset-save').click()
  await vi.waitFor(() =>
    expect(presets().querySelector('[role="alert"]')?.textContent).toContain(
      'Save again to replace'
    )
  )
  saved = []
  control('preset-save').click()
  await vi.waitFor(() =>
    expect(presets().querySelector('[role="alert"]')?.textContent).toContain('to make a new one')
  )
  expect(sent('presets.save').map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2])
  const [first, second] = sent('presets.save')
  expect(first.operationId).not.toBe(second.operationId)

  press('All resources')
  expect(said()).toBe('Save or cancel the open edit first.')
  const view = host.capture()
  expect(JSON.stringify(view)).toContain('Mine')
  await openPanel()
  host.restore(view)
  await vi.waitFor(() => expect(names()).toEqual(['Guide', 'Server', 'Claude']))
  expect(control<HTMLInputElement>('preset-name').value).toBe('Mine')
})

it('names what may still be open before a preset is deleted', async () => {
  saved = [preset(), preset([GUIDE], { id: 'other', name: 'Other' })]
  unresolved = [{ step: SERVER, workspaceName: 'main' }]
  answers['presets.delete'] = () => {
    saved = saved.slice(1)
    return ok({ status: 'deleted', id: 'review' })
  }
  await openHome()
  press('Delete Review')
  await vi.waitFor(() => expect(control('preset-delete-now')).not.toBeNull())
  expect(document.activeElement?.getAttribute('aria-label')).toBe(
    "Delete Review? Open tabs and agents stay as they are. It isn't known if Server started. Look in main."
  )
  control('preset-delete-now').click()
  await vi.waitFor(() => expect(said()).toBe('Preset deleted.'))
  expect(sent('presets.delete')).toMatchObject([{ id: 'review', expectedRevision: 1 }])
  expect(names()).toEqual(['Other'])
  expect(document.activeElement).toBe(named('Open preset Other'))
})

it('lets a paired device preview and do nothing else', async () => {
  canEdit = false
  const handles = (worker: string) =>
    PLACES.map((one, index) => ({ ...one, place: `${worker}-${index}` }))
  places = handles('old')
  answers['presets.preview'] = ({ place }) => {
    if (!places.some((one) => one.place === place)) {
      return refused('unknown_workspace')
    }
    const {
      runId: _run,
      digest: _digest,
      revision: _revision,
      ...shown
    } = previewed([previewRow(GUIDE)])
    return ok(shown)
  }
  await openHome()
  const labels = () =>
    [...presets().querySelectorAll('button')].map(({ textContent }) => textContent)
  expect(labels()).toEqual(['Preview'])
  expect(presets().textContent).toContain('Open presets on the computer that has this project.')
  places = handles('new')
  press('Preview Review')
  await vi.waitFor(() => expect(statuses()).toEqual(['Will open']))
  expect(sent('presets.preview').map(({ place }) => place)).toEqual(['old-0', 'new-0'])
  expect(labels()).toEqual(['Close'])
  expect(host.invoke.mock.calls.some(([command]) => command === 'starts.options')).toBe(false)
})

it('fills in Start work for an agent without approving or typing anything', async () => {
  const secret = entry('Plan', { visibility: 'people' })
  answers['presets.open'] = () =>
    ok(run([OPENED[0], resultRow(PLAN, 'opened', { entry: secret }), OPENED[2]]))
  answers['resources.list'] = ({ only }) =>
    listed([entry('Guide'), secret].filter(({ id }) => !only || id === only))
  answers['starts.plan'] = () => refused('preset_changed')
  await openRun()
  press('Review start: Claude')
  const start = (name: string) =>
    find<HTMLInputElement & HTMLButtonElement>(`#start [data-control="${name}"]`)
  await vi.waitFor(() => expect(start('preview').disabled).toBe(false))
  expect(start('use-Guide').checked).toBe(true)
  expect(start('use-Plan').checked).toBe(false)
  expect(find('#start').textContent).toContain('1 left out because only people can use it.')
  expect(start('goal').value).toBe('')
  // The place, the agent and the way to start were chosen in the preset.
  expect(find('#start').querySelectorAll('select, input[type="radio"]')).toHaveLength(0)
  expect(find('#start dl').textContent).toBe('PresetReviewStart asTaskWheremainAgentClaude')
  expect(sent('starts.plan')).toEqual([])

  start('goal').value = 'Fix the login page'
  start('goal').dispatchEvent(new Event('input'))
  start('preview').click()
  await vi.waitFor(() =>
    expect(said()).toBe('Something changed after you reviewed this. Preview it again.')
  )
  expect(sent('starts.plan')).toEqual([
    {
      projectKey: APP,
      preset: { runId: 'run_one', stepId: 'step_agent' },
      target: 'task',
      goal: 'Fix the login page',
      workspaceId: MAIN,
      agent: 'claude',
      resources: [{ id: 'Guide', includeText: false }]
    }
  ])
  expect(find('#start').hidden).toBe(true)
  expect(document.activeElement).toBe(named('Review start: Claude'))
})

it('keeps the rest of the home when the presets cannot be read', async () => {
  answers['presets.list'] = () => Promise.reject(new Error('timed_out'))
  await openHome()
  await vi.waitFor(() =>
    expect(presets().textContent).toContain("Couldn't read the presets. Refresh to try again.")
  )
  expect(find('#home').hidden).toBe(false)
  expect(said()).toBe('')
  expect(named('New preset')).toBeUndefined()
})
