// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown>

const host = vi.hoisted(() => ({
  review: (_captureId: string) => {},
  close: vi.fn<() => void>(),
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: host.close,
  invoke: host.invoke,
  onCaptureReview: (handler: typeof host.review) => {
    host.review = handler
  },
  onPanelCommand: () => {},
  onPanelResync: () => {},
  onPanelHidden: () => {},
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: () => {}
}))

const CAPTURE = '00000000-0000-4000-8000-000000000001'
const ok = (value: object) => ({ ok: true, value })
const projects = [
  { key: 'project:one', label: 'App', group: null, kind: 'project' },
  { key: 'folder:two', label: 'Notes', group: null, kind: 'folder' }
]
const chat = {
  version: 1,
  captureId: CAPTURE,
  projectKey: 'folder:two',
  suggestedProjectKey: 'folder:two',
  title: 'Cache size',
  source: { kind: 'chat' },
  excerpt: { text: '<b>Use the smaller cache</b>', shortened: true }
}
const costs = { id: 'costs', name: 'Costs', revision: 3, size: 1 }
const saved = (status: string) =>
  ok({
    status,
    entry: { id: 'a', source: { kind: 'chat', name: 'Cache size' }, user: { label: null } }
  })

let answers: Record<string, (input: Input) => unknown>

const find = <T extends Element>(selector: string) =>
  document.querySelector<T>(`#review ${selector}`)!
const press = (control: string) =>
  find<HTMLButtonElement>(`button[data-control="${control}"]`).click()
const saves = () =>
  host.invoke.mock.calls.filter(([name]) => name === 'captures.save').map(([, input]) => input)
const feedback = () => find('.form [aria-live]').textContent

async function openReview(draft: object = chat) {
  answers['captures.review'] = () => ok({ draft })
  document.body.innerHTML = readFileSync(
    join(import.meta.dirname, 'resources.html'),
    'utf8'
  ).replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  host.review(CAPTURE)
  await vi.waitFor(() => expect(find('button')).not.toBeNull())
}

beforeEach(() => {
  host.close.mockReset()
  answers = {
    'panel.projects': () => ({ canEdit: true, projects }),
    'resources.list': () =>
      ok({
        items: [],
        placements: [],
        associations: [],
        inherited: [],
        starts: [],
        health: [],
        nextCursor: null
      }),
    'resources.check': () => ok({ states: [] }),
    'collections.list': () => ok({ items: [costs], workstreams: [], attention: 0 }),
    'captures.save': () => saved('saved')
  }
  host.invoke.mockReset().mockImplementation(async (command, input) => answers[command](input))
})

it('starts with the reference alone, for people only, in the project it came from', async () => {
  await openReview()
  expect(document.activeElement).toBe(find('[name="title"]'))
  const project = find<HTMLSelectElement>('[name="project"]')
  expect([project.value, project.disabled]).toEqual(['folder:two', true])
  expect(find('pre').textContent).toBe('<b>Use the smaller cache</b>')
  expect(find('pre').children).toHaveLength(0)
  press('save')
  await vi.waitFor(() => expect(find('[role="status"]').textContent).toBe('Saved.'))
  expect(saves()).toEqual([
    {
      projectKey: 'folder:two',
      operationId: expect.any(String),
      captureId: CAPTURE,
      title: 'Cache size',
      purpose: null,
      visibility: 'people',
      keepText: false,
      addTo: null
    }
  ])
  press('close')
  expect(host.close).toHaveBeenCalledOnce()
})

it('sends the same operation again after a lost reply, and a new one after an edit', async () => {
  await openReview()
  answers['captures.save'] = () => Promise.reject(new Error('disconnected'))
  for (const title of ['Cache size', 'Cache size', 'Cache']) {
    find<HTMLInputElement>('[name="title"]').value = title
    press('save')
    await vi.waitFor(() => expect(feedback()).toMatch(/Try again/))
  }
  const [first, second, third] = saves().map(({ operationId }) => operationId)
  expect(second).toBe(first)
  expect(third).not.toBe(first)
  answers['captures.save'] = () => saved('exists')
  press('save')
  await vi.waitFor(() =>
    expect(find('[role="status"]').textContent).toBe(
      'Already saved as “Cache size”. Nothing was changed.'
    )
  )
})

it('saves nothing when it is cancelled', async () => {
  await openReview()
  press('cancel')
  expect(host.close).toHaveBeenCalledOnce()
  expect(saves()).toEqual([])
})

it('asks for the copy that terminal output needs and for the reason a collection needs', async () => {
  await openReview({ ...chat, source: { kind: 'terminal' } })
  press('save')
  expect(feedback()).toBe('Tick the box to save a copy of this text.')
  find<HTMLInputElement>('[name="keep"]').checked = true
  await vi.waitFor(() => expect(find('option[value="costs"]')).not.toBeNull())
  find<HTMLSelectElement>('[name="collection"]').value = 'costs'
  press('save')
  expect(document.activeElement).toBe(find('[name="purpose"]'))
  expect(saves()).toEqual([])
  find<HTMLInputElement>('[name="purpose"]').value = 'Shows what it costs'
  press('save')
  await vi.waitFor(() => expect(find('[role="status"]').textContent).toBe('Added to “Costs”.'))
  expect(saves()).toMatchObject([
    {
      keepText: true,
      purpose: 'Shows what it costs',
      addTo: { collectionId: 'costs', expectedRevision: 3 }
    }
  ])
})

it('says why something can no longer be saved and keeps what was typed', async () => {
  await openReview()
  answers['captures.save'] = () => ({ ok: false, code: 'source_missing', message: '' })
  find<HTMLInputElement>('[name="title"]').value = 'My name for it'
  press('save')
  await vi.waitFor(() =>
    expect(feedback()).toBe("This isn't there any more, so it can't be saved or opened.")
  )
  expect(find<HTMLInputElement>('[name="title"]').value).toBe('My name for it')

  await openReview({ ...chat, projectKey: 'project:gone' })
  expect(find('[role="status"]').textContent).toBe(
    'This project is no longer shared with this plugin.'
  )
})
