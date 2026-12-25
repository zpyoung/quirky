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
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: (handler: typeof host.command) => {
    host.command = handler
  },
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
  pinnedAt: null,
  binding: { revision: 1, sourceRevision: null, boundAt: 1 }
})
const listed = (...items: object[]) => ({
  ok: true,
  value: {
    items,
    placements: [],
    associations: [],
    inherited: [],
    starts: [],
    health: [],
    nextCursor: null
  }
})
const ok = (value: object) => ({ ok: true, value })
const found = (
  id: string,
  health: { state: string; [key: string]: unknown },
  more: object = {}
) => ({
  id,
  health: {
    reason: null,
    coverage: 'none',
    observedRevision: null,
    successor: null,
    checkedAt: 1,
    ...health
  },
  checked: !['unknown', 'offline'].includes(health.state),
  repairs: [],
  checkouts: [],
  ...more
})
const checked = (health: Parameters<typeof found>[1], more?: object) =>
  ok({ states: [found('app', health, more)] })

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
const text = (selector: string) => find(selector).textContent
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
const press = (name: string) => button(name)!.click()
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
    'collections.list': () => ok({ items: [], workstreams: [], attention: 0 }),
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
    checked(
      { state: 'ambiguous' },
      {
        checkouts: [
          { workspaceKey: MAIN, name: 'app' },
          { workspaceKey: TWIN, name: twinName }
        ]
      }
    )
  answers['resources.open'] = () => ok({ opened: true, state: 'current', reason: null })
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

it('shows what a repair affects before it makes it', async () => {
  const now = 'b'.repeat(64)
  const use = { membershipId: 'in-costs', resourceId: 'app' }
  const page = (revision: number) => {
    const item = entry('app', { ...exact, lines }, revision)
    const reply = listed({
      ...item,
      binding: { revision, sourceRevision: lines.digest, boundAt: 1 }
    })
    const placements = [{ ...use, collectionId: 'costs', collectionName: 'Costs' }]
    const inherited = [{ id: 'lnk_2', resourceId: 'app', kind: 'workstream', name: 'Runner costs' }]
    return ok({ ...reply.value, placements, inherited })
  }
  answers['resources.list'] = () => page(1)
  answers['resources.check'] = () =>
    checked({ state: 'changed', reason: 'lines', observedRevision: now }, { repairs: ['accept'] })
  const replies = [
    {
      ok: false,
      code: 'placements_changed',
      placements: [{ ...use, collectionId: 'costs', collectionName: 'Costs' }],
      associations: [
        {
          id: 'lnk_1',
          subject: { kind: 'resource', id: 'app' },
          kind: 'workstream',
          name: 'Cutover'
        }
      ]
    },
    ok({ status: 'relinked', entry: entry('app', anywhere, 2) }),
    { ok: false, code: 'source_changed', message: '' }
  ]
  answers['resources.relink'] = () => replies.shift()
  await openPanel()
  await vi.waitFor(() => expect(rowButtons()).toContain('Use the current lines'))
  expect(rowButtons()).toContain('Open')
  expect(text('[data-state]')).toContain('Saved with aaaaaaaaaaaa, now bbbbbbbbbbbb.')
  expect(text('[data-affected]')).toBe('Used in Costs Runner costs')

  press('Use the current lines: app.ts')
  await vi.waitFor(() =>
    expect(text('.question')).toContain('This changes it for: Costs and Runner costs.')
  )
  expect(sent('resources.relink')).toEqual([])
  press('Update')
  await vi.waitFor(() => expect(text('.question')).toContain('Costs, Cutover, and Runner costs'))
  await settled()

  answers['resources.list'] = () => page(2)
  answers['resources.check'] = () =>
    checked({ state: 'missing', reason: 'workspace' }, { repairs: ['any_checkout', 'choose'] })
  press('Update')
  await vi.waitFor(() => expect(text('[data-state]')).toContain('Its checkout was removed.'))
  expect(text('#feedback')).toBe('Updated.')
  expect(rowButtons()).not.toContain('Open')
  await settled()
  press('Use any checkout: app.ts')
  await vi.waitFor(() => expect(text('.question')).toContain('Look for this in any checkout?'))
  press('Update')
  await vi.waitFor(() => expect(text('#feedback')).toContain('changed again after it was checked'))
  const current = { kind: 'current', observed: now }
  expect(sent('resources.relink')).toMatchObject([
    { id: 'app', expectedRevision: 1, target: current, confirmedAssociations: [] },
    {
      expectedRevision: 1,
      target: current,
      confirmedMemberships: ['in-costs'],
      confirmedAssociations: ['lnk_1']
    },
    { expectedRevision: 2, target: { ...anywhere, lines } }
  ])
})

it('follows a renamed file, and shows where it was before', async () => {
  const moved = { ...entry('app', { ...exact, path: 'src/main.ts', name: 'src/main.ts' }, 2) }
  const followed = { ...moved, binding: { revision: 2, sourceRevision: null, boundAt: 2 } }
  answers['resources.list'] = () => listed(entry('app', exact))
  answers['resources.check'] = () =>
    checked({ state: 'current', reason: 'followed', coverage: 'presence' }, { entry: followed })
  answers['resources.bindings'] = () =>
    ok({
      replaced: [
        {
          revision: 1,
          source: { ...exact, name: 'src/app.ts' },
          sourceRevision: 'c'.repeat(64),
          replacedAt: 2,
          cause: 'followed'
        }
      ]
    })
  await openPanel()
  await vi.waitFor(() => expect(text('#resources strong')).toBe('src/main.ts'))
  expect(text('[data-state]')).toContain('It was renamed')
  press('What src/main.ts pointed to before')
  await vi.waitFor(() => expect(text('[data-binding="1"]')).toContain('src/app.ts'))
  expect(text('[data-binding="1"]')).toContain('Revision cccccccccccc')
})

it('checks everything a page at a time and counts what it could not check', async () => {
  answers['resources.refresh'] = ({ cursor }) =>
    cursor
      ? ok({
          states: [
            // Found by an earlier check. Its provider wasn't asked this time.
            found('c', { state: 'current' }, { checked: false }),
            found('d', { state: 'unknown', reason: 'no_answer' }),
            found('e', { state: 'unknown', reason: 'not_checkable', checkedAt: null })
          ],
          nextCursor: null,
          total: 5
        })
      : ok({
          states: [found('app', { state: 'missing' }), found('b', { state: 'current' })],
          nextCursor: 'second-page',
          total: 5
        })
  await openPanel()
  expect(find<HTMLElement>('#attention').hidden).toBe(true)
  answers['resources.list'] = () => listed(entry('app', anywhere))
  answers['collections.list'] = () => ok({ items: [], workstreams: [], attention: 1 })
  press('Check all')
  await vi.waitFor(() =>
    expect(text('#check-status')).toBe(
      "Checked 2 of 5. Needs attention: 1. Couldn't be checked now: 2. Can't be checked: 1."
    )
  )
  await vi.waitFor(() => expect(find<HTMLElement>('#attention').hidden).toBe(false))
  await settled()
  press('Needs attention (1)')
  await vi.waitFor(() =>
    expect(sent('resources.list').at(-1)).toEqual({ projectKey: 'project:one', attention: true })
  )
  await settled()
  expect(find('#attention').getAttribute('aria-pressed')).toBe('true')
  expect(find<HTMLElement>('#save-form').hidden).toBe(true)
})

it('stops a whole check when the user says so or shows another project', async () => {
  const replies: ((page: object) => void)[] = []
  answers['resources.refresh'] = () => new Promise((resolve) => replies.push(resolve))
  const firstPage = ok({
    states: [found('b', { state: 'current' })],
    nextCursor: 'second-page',
    total: 5
  })
  await openPanel()
  press('Check all')
  await vi.waitFor(() => expect(replies).toHaveLength(1))
  press('Stop checking')
  replies[0](firstPage)
  await vi.waitFor(() =>
    expect(text('#check-status')).toBe('The check was stopped. Checked 1 of 5.')
  )
  await settled()

  press('Check all')
  await vi.waitFor(() => expect(replies).toHaveLength(2))
  host.slot({ slotId: 'resources-workspace', projectKey: 'folder:two' })
  replies[1](firstPage)
  await settled()
  await vi.waitFor(() => expect(button('Check all')).toBeTruthy())
  expect(find<HTMLElement>('#check-status').hidden).toBe(true)
  expect(sent('resources.refresh')).toHaveLength(2)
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
  answers['resources.check'] = () =>
    ok({ states: [{ id: 'app', state: 'missing', reason: null, checkedAt: 1, checked: true }] })
  await openPanel()
  await vi.waitFor(() => expect(text('[data-state]')).toContain("This isn't there any more."))
  expect(rowButtons()).toEqual(['Copy Quirky link', 'Linked work', 'Exact copies'])
})
