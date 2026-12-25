// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown>
type Editor = {
  path: string
  workspaceId: string
  unsaved: boolean
  lines?: { start: number; end: number }
}
type Selection = { projectKey: string; editor?: Editor }

const host = vi.hoisted(() => ({
  command: (_command: string, _selection?: Selection) => {},
  slot: (_target: { slotId: string; projectKey: string }) => {},
  capture: (): unknown => null,
  restore: (_view: unknown) => {},
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: (handler: typeof host.command) => {
    host.command = handler
  },
  onPanelSlot: (handler: typeof host.slot) => {
    host.slot = handler
  },
  registerView: (_version: number, capture: () => unknown, restore: (view: unknown) => void) => {
    Object.assign(host, { capture, restore })
  }
}))

const MAIN = 'worktree:app::/work/app'
const TWIN = 'worktree:app::/work/twin'
const lines = { start: 3, end: 6, digest: 'a'.repeat(64) }
const exact = { kind: 'workspace-path', workspaceKey: MAIN, path: 'src/app.ts', item: 'file' }
const anywhere = { kind: 'project-path', path: 'src/app.ts', item: 'file' }

const entry = (id: string, source: object, revision = 1) => ({
  id,
  revision,
  scope: { hostId: 'local', projectKey: 'project:one' },
  source: { identity: id, name: `${id}.ts`, ...source },
  user: { label: null },
  guidance: null,
  pinnedAt: null
})
const listed = (...items: object[]) => ({
  ok: true,
  value: { items, placements: [], associations: [], nextCursor: null }
})
const ok = (value: object) => ({ ok: true, value })
const checked = (state: object) => ok({ states: [state] })

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
const text = (selector: string) => find(selector).textContent
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!
    .click()
const rowButtons = () =>
  [...document.querySelectorAll('#resources button')].map(({ textContent }) => textContent)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const settled = () =>
  vi.waitFor(() => {
    expect(find('main').hasAttribute('aria-busy')).toBe(false)
    expect(find<HTMLButtonElement>('#save').disabled).toBe(false)
  })
function choose(selector: string, value: string) {
  const select = find<HTMLSelectElement>(selector)
  select.value = value
  select.dispatchEvent(new Event('change'))
}

let canEdit: boolean
let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}

const fromEditor = (editor: Partial<Editor> = {}) =>
  host.command('file.save', {
    projectKey: 'project:one',
    editor: { path: 'src/app.ts', workspaceId: MAIN, unsaved: false, ...editor }
  })

beforeEach(() => {
  canEdit = true
  answers = {
    'resources.list': () => listed(),
    'collections.list': () => ok({ items: [], workstreams: [] }),
    'resources.check': () => ok({ states: [] }),
    'files.describe': (input) =>
      ok({ target: { ...exact, ...(input.lines ? { lines } : {}) }, checkout: 'app' }),
    'resources.save': () => ok({ status: 'saved', entry: entry('new', anywhere) })
  }
  const projects = [
    { key: 'project:one', label: 'App', group: null, kind: 'project' },
    { key: 'folder:two', label: 'Notes', group: null, kind: 'folder' }
  ]
  host.invoke
    .mockReset()
    .mockImplementation(async (command, input) =>
      command === 'panel.projects' ? { canEdit, projects } : answers[command](input)
    )
})

it('saves the selected lines for any checkout, or for this one when the user says so', async () => {
  await openPanel()
  for (const mode of ['any', 'exact']) {
    fromEditor({ lines: { start: 3, end: 6 } })
    await vi.waitFor(() => expect(text('#chosen')).toBe('src/app.ts'))
    expect(text('#lines-field')).toContain('Only lines 3 to 6')
    expect(text('#mode-exact')).toBe('Only in this checkout: app')
    choose('#mode', mode)
    await settled()
    press('Save')
    await vi.waitFor(() => expect(text('#chosen')).toBe('No file or folder chosen'))
    await settled()
  }
  expect(sent('files.describe')[0]).toEqual({
    projectKey: 'project:one',
    workspaceKey: MAIN,
    path: 'src/app.ts',
    lines: { start: 3, end: 6 }
  })
  expect(sent('resources.save').map(({ target }) => target)).toEqual([
    { ...anywhere, lines },
    { ...exact, lines }
  ])
})

it('never ties unsaved lines to the file on disk', async () => {
  await openPanel()
  fromEditor({ unsaved: true, lines: { start: 3, end: 6 } })
  await vi.waitFor(() => expect(text('#feedback')).toContain('unsaved changes'))
  expect(sent('files.describe')[0]).not.toHaveProperty('lines')
  expect(find<HTMLElement>('#lines-field').hidden).toBe(true)
  await settled()
  press('Save')
  await vi.waitFor(() => expect(sent('resources.save')).toHaveLength(1))
  expect(sent('resources.save')[0].target).toEqual(anywhere)
})

it('asks for a saved file when the command had none to offer', async () => {
  await openPanel()
  host.command('file.save', { projectKey: 'project:one' })
  await vi.waitFor(() => expect(text('#feedback')).toContain('Open a saved file'))
  expect(sent('files.describe')).toEqual([])
})

it('waits for the file chooser as one request and keeps the choice to its own project', async () => {
  const replies = [
    ok({ status: 'choosing' }),
    ok({ status: 'picked', target: { ...exact, path: 'src', item: 'folder' }, checkout: 'app' })
  ]
  answers['files.pick'] = () => replies.shift()
  await openPanel()
  press('File or folder')
  press('Choose folder')
  await vi.waitFor(() => expect(text('#chosen')).toBe('src'))
  expect(text('#chosen-hint')).toContain('Only the folder is saved')
  const [first, second] = sent('files.pick')
  expect(first).toMatchObject({ item: 'folder' })
  expect(second).toEqual(first)

  await settled()
  host.slot({ slotId: 'resources-workspace', projectKey: 'folder:two' })
  await vi.waitFor(() => expect(text('#chosen')).toBe('No file or folder chosen'))
  await settled()
  press('Save')
  expect(text('#feedback')).toBe('Choose a file or folder first.')
  expect(sent('resources.save')).toEqual([])
})

it('opens the checkout that was chosen when more than one has the file', async () => {
  let twinName = 'twin'
  answers['resources.list'] = () => listed(entry('app', anywhere))
  answers['resources.check'] = () =>
    checked({
      id: 'app',
      state: 'ambiguous',
      reason: null,
      repair: null,
      lines: null,
      checkouts: [
        { workspaceKey: MAIN, name: 'app' },
        { workspaceKey: TWIN, name: twinName }
      ]
    })
  answers['resources.open'] = () => ok({ opened: true, state: 'available', reason: null })
  await openPanel()
  await vi.waitFor(() => expect(text('[data-state]')).toContain('More than one checkout'))
  press('Open app.ts')
  await settled()
  choose('#resources [data-control="checkout"]', TWIN)
  press('Open app.ts')
  await settled()
  twinName = 'twin after a rename'
  press('Refresh')
  await vi.waitFor(() => expect(text('#resources [data-control="checkout"]')).toContain(twinName))
  await settled()
  press('Open app.ts')
  await settled()
  expect(sent('resources.open').map(({ workspaceKey }) => workspaceKey)).toEqual([MAIN, TWIN, TWIN])
})

it('repairs a file whose lines changed or whose checkout is gone', async () => {
  const now = { ...lines, digest: 'b'.repeat(64) }
  const lost = { id: 'app', checkouts: [] }
  const relinked = () => ok({ status: 'relinked', entry: entry('app', anywhere, 2) })
  answers['resources.list'] = () => listed(entry('app', { ...exact, lines }))
  answers['resources.check'] = () =>
    checked({ ...lost, state: 'changed', reason: 'lines', repair: 'accept', lines: now })
  answers['resources.relink'] = relinked
  await openPanel()
  await vi.waitFor(() => expect(rowButtons()).toContain('Use the current lines'))
  expect(rowButtons()).toContain('Open')

  answers['resources.check'] = () =>
    checked({ ...lost, state: 'missing', reason: 'workspace', repair: 'any_checkout', lines: null })
  press('Use the current lines: app.ts')
  await vi.waitFor(() => expect(text('[data-state]')).toBe('Its checkout was removed.'))
  expect(text('#feedback')).toBe('Updated.')
  expect(rowButtons()).not.toContain('Open')
  press('Use any checkout: app.ts')
  await vi.waitFor(() => expect(sent('resources.relink')).toHaveLength(2))
  expect(sent('resources.relink')).toMatchObject([
    { id: 'app', expectedRevision: 1, target: { ...exact, lines: now } },
    { id: 'app', expectedRevision: 1, target: { ...anywhere, lines } }
  ])
})

it('keeps a chosen file when the panel is opened again', async () => {
  await openPanel()
  fromEditor({ lines: { start: 3, end: 6 } })
  await vi.waitFor(() => expect(text('#chosen')).toBe('src/app.ts'))
  const view = JSON.parse(JSON.stringify(host.capture()))
  await openPanel()
  host.restore(view)
  await vi.waitFor(() => expect(text('#chosen')).toBe('src/app.ts'))
  await settled()
  press('Save')
  await vi.waitFor(() => expect(sent('resources.save')).toHaveLength(1))
  expect(sent('resources.save')[0].target).toEqual({ ...anywhere, lines })
})

it('shows a paired reader that a file is gone and offers nothing to do about it', async () => {
  canEdit = false
  answers['resources.list'] = () => listed(entry('app', anywhere))
  answers['resources.check'] = () => checked({ id: 'app', state: 'missing' })
  await openPanel()
  await vi.waitFor(() => expect(text('[data-state]')).toBe("This isn't there any more."))
  expect(rowButtons()).toEqual(['Copy Quirky link'])
})
