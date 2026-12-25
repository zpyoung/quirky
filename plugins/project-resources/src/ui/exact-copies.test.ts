// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown>

const host = vi.hoisted(() => ({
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
  onPanelSlot: () => {},
  registerView: () => {}
}))

const DAY_MS = 24 * 60 * 60 * 1000
const capturedAt = Date.UTC(2026, 11, 25, 12)
const MAIN = 'worktree:app::/work/app'
const FIX = 'worktree:app::/work/fix'
const file = { kind: 'project-path', path: 'src/limits.ts', item: 'file' }
const snippet = { kind: 'snippet', text: 'Limit: 30' }

const entry = (id: string, source: object, visibility = 'agents') => ({
  id,
  revision: 4,
  scope: { hostId: 'local', projectKey: 'project:one' },
  source: { identity: id, name: id, ...source },
  user: { label: null },
  guidance: null,
  pinnedAt: null,
  visibility,
  binding: { revision: 2, sourceRevision: null, boundAt: 1 }
})
const copyOf = (id: string, more: object = {}, source: object = {}) => ({
  id,
  resourceId: 'limits',
  hasResource: true,
  label: 'limits',
  revision: 'git:abc:def',
  digest: 'd'.repeat(64),
  contentDigest: 'c'.repeat(64),
  state: 'kept',
  capturedAt,
  expiresAt: capturedAt + 90 * DAY_MS,
  workspaceName: 'app',
  source: {
    kind: 'project-path',
    lines: { start: 3, end: 9 },
    headCommit: 'a'.repeat(40),
    uncommitted: true,
    record: null,
    coverage: { files: 1, bytes: 90, omitted: {} },
    ...source
  },
  uses: [],
  usedBy: { loops: 0, runs: 0 },
  ...more
})
type Copy = ReturnType<typeof copyOf>

const ok = (value: object) => ({ ok: true, value })
const refused = (code: string, more: object = {}) => ({ ok: false, code, message: '', ...more })
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
const press = (name: string) => button(name)!.click()
const control = (name: string) => find<HTMLButtonElement>(`#resources [data-control="${name}"]`)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const said = () => find('#feedback').textContent
const settled = () =>
  vi.waitFor(() => {
    expect(find('main').hasAttribute('aria-busy')).toBe(false)
    expect(find<HTMLButtonElement>('#save').disabled).toBe(false)
  })

let canEdit: boolean
let rows: object[]
let copies: Copy[]
let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}

beforeEach(() => {
  canEdit = true
  rows = [entry('limits', file)]
  copies = []
  answers = {
    'resources.list': () =>
      ok({
        items: rows,
        placements: [],
        associations: [],
        inherited: [],
        starts: [],
        health: [],
        nextCursor: null
      }),
    'collections.list': () => ok({ items: [], workstreams: [], attention: 0 }),
    'resources.check': () => ok({ states: [] }),
    'inputs.list': ({ resourceId }) => {
      const items = copies.filter((copy) => !resourceId || copy.resourceId === resourceId)
      const usable = items.filter(({ state }) => state === 'kept').length
      return ok({ items, total: items.length, usable, nextCursor: null })
    },
    'inputs.read': ({ id }) => ok({ id, state: 'kept', text: `text of ${String(id)}` }),
    'inputs.freeze': () => {
      copies = [copyOf('inp_new'), ...copies]
      return ok({ status: 'saved', copy: copies[0] })
    }
  }
  host.invoke.mockReset().mockImplementation(async (command, input) =>
    command === 'panel.projects'
      ? {
          canEdit,
          projects: [{ key: 'project:one', label: 'App', group: null, kind: 'project' }]
        }
      : answers[command](input)
  )
})

it('saves a copy of the reviewed revision and shows its text at once', async () => {
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() => expect(find('.linked .snippet').textContent).toBe('text of inp_new'))
  await vi.waitFor(() =>
    expect(said()).toBe(
      "Exact copy saved. Later changes to the source don't affect it. Unsaved changes in an editor aren't included."
    )
  )
  expect(sent('inputs.freeze')).toEqual([
    {
      projectKey: 'project:one',
      operationId: expect.any(String),
      id: 'limits',
      expectedBindingRevision: 2
    }
  ])
  expect(find('[data-copy="inp_new"] .meta').textContent).toMatch(
    /^Lines 3–9 · Working files in app, different from the last commit · Copied .*2026, .* · Kept until .*2027, later if it's opened again$/
  )
  expect(button('Exact copies of limits')!.getAttribute('aria-expanded')).toBe('true')
})

it('asks about a partial folder again when more was left out by then', async () => {
  const omitted = [
    { binary: 2, generated: 1, secret: 1 },
    { binary: 3, generated: 1, secret: 1 },
    {}
  ]
  answers['inputs.freeze'] = () => {
    const left = omitted.shift()!
    return Object.keys(left).length > 0
      ? refused('partial_source', { omitted: left })
      : ok({ status: 'saved', copy: (copies = [copyOf('inp_new')])[0] })
  }
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() =>
    expect(find('.question').textContent).toBe(
      '4 files would be left out: 2 not text, 1 generated, 1 may hold secrets. Save the copy without them?'
    )
  )
  expect(document.activeElement).toBe(control('copy-confirm'))
  control('copy-confirm').click()
  await vi.waitFor(() => expect(find('.question').textContent).toContain('5 files'))
  await settled()
  control('copy-confirm').click()
  await vi.waitFor(() => expect(find('.linked .snippet')).not.toBeNull())
  expect(document.querySelector('.question')).toBeNull()
  const asked = sent('inputs.freeze')
  expect(asked.map(({ accept }) => accept)).toEqual([undefined, { omitted: 4 }, { omitted: 5 }])
  expect(new Set(asked.map(({ operationId }) => operationId)).size).toBe(3)
})

it('backs out of a partial copy with Escape and saves nothing', async () => {
  answers['inputs.freeze'] = () => refused('partial_source', { omitted: { generated: 1 } })
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() =>
    expect(find('.question').textContent).toContain('1 file would be left out')
  )
  control('copy-confirm').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  )
  expect(document.querySelector('.question')).toBeNull()
  expect(document.activeElement).toBe(control('exact-copy'))
  expect(sent('inputs.freeze')).toHaveLength(1)
})

it('copies from the checkout the user names, and never picks one', async () => {
  answers['inputs.freeze'] = ({ workspaceId }) =>
    workspaceId
      ? ok({ status: 'saved', copy: (copies = [copyOf('inp_new')])[0] })
      : refused('choose_checkout', {
          checkouts: [
            { workspaceKey: MAIN, name: 'app' },
            { workspaceKey: FIX, name: 'fix' }
          ]
        })
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() => expect(control('copy-checkout')).not.toBeNull())
  const select = find<HTMLSelectElement>('[data-control="copy-checkout"]')
  select.value = FIX
  select.dispatchEvent(new Event('change'))
  control('copy-confirm').click()
  await vi.waitFor(() => expect(find('.linked .snippet')).not.toBeNull())
  expect(sent('inputs.freeze').at(-1)).toMatchObject({ workspaceId: FIX })
})

it('asks for a new copy after a lost reply, because the source can have changed since', async () => {
  const save = answers['inputs.freeze']
  answers['inputs.freeze'] = () => {
    answers['inputs.freeze'] = save
    throw new Error('disconnected')
  }
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() => expect(said()).toBe("Couldn't reach Project Resources. Try again."))
  await settled()
  press('Save an exact copy of limits')
  await vi.waitFor(() => expect(said()).toContain('Exact copy saved.'))
  const [first, second] = sent('inputs.freeze')
  expect(second.operationId).not.toBe(first.operationId)
})

it('says when only the start of something was kept, or when nobody knows', async () => {
  copies = [
    copyOf('inp_1', {}, { kind: 'chat', lines: null, coverage: null, keptText: 'start' }),
    copyOf('inp_2', {}, { kind: 'artifact', lines: null, coverage: null, keptText: 'unknown' }),
    copyOf('inp_3', {}, { kind: 'chat', lines: null, coverage: null, keptText: 'whole' })
  ]
  await openPanel()
  press('Exact copies of limits')
  await vi.waitFor(() => expect(find('[data-copy="inp_3"]')).not.toBeNull())
  const aboutOf = (id: string) => find(`[data-copy="${id}"]`).textContent
  expect(aboutOf('inp_1')).toContain('Only the start of what was selected.')
  expect(aboutOf('inp_2')).toContain('This may be only the start of what was selected.')
  expect(aboutOf('inp_3')).not.toContain('the start of what was selected')
})

it('says that an earlier copy is kept for longer, and why something has none', async () => {
  rows = [
    entry('limits', snippet),
    entry('private', snippet, 'people'),
    entry('page', {
      kind: 'link',
      url: 'https://example.com'
    })
  ]
  copies = [copyOf('inp_old')]
  answers['inputs.freeze'] = ({ id }) =>
    id === 'limits' ? ok({ status: 'exists', copy: copies[0] }) : refused('people_only')
  await openPanel()
  press('Save an exact copy of limits')
  await vi.waitFor(() =>
    expect(said()).toMatch(/^You already have this exact copy\. It's now kept until .*2027\.$/)
  )
  press('Save an exact copy of private')
  await vi.waitFor(() =>
    expect(said()).toBe('Only people can use this. Choose Let agents use this first.')
  )
  expect(button('Save an exact copy of page')).toBeUndefined()
})

it('deletes a copy only after saying who that stops', async () => {
  copies = [
    copyOf('inp_1', { usedBy: { loops: 1, runs: 0 }, uses: [{ kind: 'loop', name: 'Nightly' }] })
  ]
  answers['inputs.delete'] = () => {
    copies = [copyOf('inp_1', { state: 'deleted' })]
    return ok({ status: 'deleted', copy: copies[0] })
  }
  await openPanel()
  press('Exact copies of limits')
  await vi.waitFor(() => expect(control('copy-delete-inp_1')).not.toBeNull())
  expect(find('[data-copy]').textContent).toContain('Opened for loop “Nightly”')
  control('copy-delete-inp_1').click()
  expect(find('.question').textContent).toContain('Loops and pipelines that require it will pause.')
  expect(sent('inputs.delete')).toEqual([])
  control('copy-confirm').click()
  await vi.waitFor(() => expect(said()).toBe('Exact copy deleted.'))
  expect(find('[data-copy]').textContent).toContain('This copy was deleted, so nothing can use it.')
  expect(control('copy-show-inp_1')).toBeNull()
})

it('lists the copies of removed resources with the project', async () => {
  rows = []
  copies = [
    copyOf('inp_1', { hasResource: false, label: 'Old limits' }),
    copyOf('inp_2', {
      usedBy: { loops: 1, runs: 23 },
      uses: [
        { kind: 'loop', name: 'Nightly' },
        ...Array.from({ length: 19 }, () => ({ kind: 'pipeline-run', name: 'Review' }))
      ]
    })
  ]
  await openPanel()
  press('All exact copies')
  await vi.waitFor(() => expect(document.querySelectorAll('#copies [data-copy]')).toHaveLength(2))
  expect(sent('inputs.list')).toEqual([{ projectKey: 'project:one', limit: 20 }])
  expect(find('[data-copy="inp_1"]').textContent).toContain('Its resource was removed.')
  expect(find('[data-copy="inp_2"]').textContent).toContain(
    'Opened for loop “Nightly”, 19 runs of “Review”, and 4 more'
  )
})

it('asks before Keep to people ends exact copies, and only then', async () => {
  const requests: Input[] = []
  answers['resources.share'] = (input) => {
    requests.push(input)
    rows = [entry('limits', file, String(input.visibility))]
    return ok({ status: 'kept', entry: rows[0] })
  }
  copies = [copyOf('inp_1'), copyOf('inp_2')]
  await openPanel()
  press('Stop letting agents use limits')
  await vi.waitFor(() =>
    expect(find('.question').textContent).toContain('This ends 2 exact copies for good.')
  )
  expect(requests).toEqual([])
  press('Keep to people')
  await vi.waitFor(() => expect(said()).toBe('Only people can use it now.'))
  expect(requests).toMatchObject([{ id: 'limits', expectedRevision: 4, visibility: 'people' }])

  copies = []
  rows = [entry('limits', file)]
  press('Refresh')
  await vi.waitFor(() => expect(button('Stop letting agents use limits')).toBeDefined())
  await settled()
  press('Stop letting agents use limits')
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  expect(document.querySelector('.question')).toBeNull()
})

it('changes nothing when nobody can say whether copies exist', async () => {
  answers['inputs.list'] = () => {
    throw new Error('disconnected')
  }
  await openPanel()
  press('Stop letting agents use limits')
  await vi.waitFor(() => expect(said()).toBe("Couldn't reach Project Resources. Try again."))
  expect(sent('resources.share')).toEqual([])
})

it('gives a paired reader the dates and counts, and nothing to press', async () => {
  canEdit = false
  answers['inputs.list'] = () =>
    ok({
      items: [
        {
          label: 'limits',
          state: 'kept',
          capturedAt,
          expiresAt: capturedAt + 90 * DAY_MS,
          usedBy: { loops: 1, runs: 2 }
        }
      ],
      total: 1,
      usable: 1,
      nextCursor: null
    })
  await openPanel()
  press('Exact copies of limits')
  await vi.waitFor(() =>
    expect(find('.linked li').textContent).toContain('Opened for 1 loop and 2 pipeline runs')
  )
  expect(find('.linked li button')).toBeNull()
  expect(button('Save an exact copy of limits')).toBeUndefined()
})
