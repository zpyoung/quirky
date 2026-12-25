// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Entry = {
  id: string
  revision: number
  source: { kind: string; name: string; url?: string; text?: string }
  user: { label: string | null }
  guidance: { description: string; assumption: null; sourceRevision: null; editedAt: number } | null
  pinnedAt: number | null
  binding: { revision: number; sourceRevision: string | null; boundAt: number }
}
type Member = {
  id: string
  resourceId: string
  revision: number
  purpose: string
  label: string | null
  note: string | null
}
type Placement = {
  membershipId: string
  resourceId: string
  collectionId: string
  collectionName: string
}
type Request = {
  projectKey: string
  operationId: string
  id: string
  expectedRevision: number
  label: string
  purpose: string
  after: string | null
  members: { resourceId: string; purpose: string }[]
  confirmedMemberships: string[]
  cursor?: string
}
type Slot = (target: { slotId: string; projectKey: string }) => void
type View = { capture: () => unknown; restore: (value: unknown) => void }

const host = vi.hoisted(() => {
  const view: View = { capture: () => null, restore: () => {} }
  return {
    slot: (_target: { slotId: string; projectKey: string }) => {},
    view,
    hide: () => {},
    reveal: () => {},
    invoke: vi.fn<(command: string, input: Request) => Promise<unknown>>()
  }
})
vi.mock('@quirky/plugin-sdk/panel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closePanel: () => {},
  invoke: host.invoke,
  onCaptureReview: () => {},
  onPanelCommand: () => {},
  onPanelResync: () => {},
  onPanelHidden: (handler: () => void) => {
    host.hide = handler
  },
  onPanelShown: (handler: () => void) => {
    host.reveal = handler
  },
  onPanelSlot: (handler: Slot) => {
    host.slot = handler
  },
  registerView: (_version: number, capture: View['capture'], restore: View['restore']) => {
    host.view = { capture, restore }
  }
}))

const entry = (id: string, name: string, revision = 1): Entry => ({
  id,
  revision,
  source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
  user: { label: name },
  guidance: null,
  pinnedAt: null,
  binding: { revision: 1, sourceRevision: null, boundAt: 1 }
})
const member = (resourceId: string, purpose: string, revision = 1): Member => ({
  id: `in-${resourceId}`,
  resourceId,
  revision,
  purpose,
  label: null,
  note: null
})
const placement = (resourceId: string, collectionName: string): Placement => ({
  membershipId: `${collectionName}-${resourceId}`,
  resourceId,
  collectionId: collectionName,
  collectionName
})
const projects = [
  { key: 'project:one', label: 'App', group: null, kind: 'project' },
  { key: 'folder:two', label: 'App', group: null, kind: 'folder' }
]
const page = (items: Entry[], placements: Placement[] = []) => ({
  ok: true,
  value: {
    items,
    placements,
    associations: [],
    inherited: [],
    starts: [],
    health: [],
    nextCursor: null
  }
})
const collection = (revision: number, size: number) => ({
  id: 'costs',
  name: 'Costs',
  revision,
  size
})
const collectionPage = (revision: number, rows: [Entry, Member][]) => ({
  ok: true,
  value: {
    collection: collection(revision, rows.length),
    items: rows.map(([item, membership]) => ({ entry: item, membership })),
    placements: [],
    associations: [],
    inherited: [],
    starts: [],
    health: [],
    nextCursor: null
  }
})
const conflict = (current: object) => ({
  ok: false,
  code: 'revision_conflict',
  message: '',
  current
})

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent) === name
  )!
const press = (name: string) => button(name).click()
const rows = () => [...document.querySelectorAll('#resources a')].map((link) => link.textContent)
const input = (label: string) =>
  [...document.querySelectorAll('#resources label, #picker label')]
    .find((candidate) => candidate.querySelector('span')?.textContent === label)!
    .querySelector<HTMLInputElement>('input, textarea')!
function type(label: string, text: string) {
  input(label).value = text
  input(label).dispatchEvent(new Event('input'))
}
const confirmRow = () => find<HTMLButtonElement>('#resources [data-control="save"]').click()
const settled = () =>
  vi.waitFor(() => {
    expect(find('main').hasAttribute('aria-busy')).toBe(false)
    expect(find<HTMLButtonElement>('#save').disabled).toBe(false)
  })

let canEdit: boolean
let answers: Record<string, (input: Request) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}

async function openCollection() {
  answers['collections.list'] = () => ({
    ok: true,
    value: { items: [collection(4, 3)], workstreams: [], attention: 0 }
  })
  answers['collections.read'] ??= () =>
    collectionPage(4, [
      [entry('a', 'Guide'), member('a', 'Why costs rose')],
      [entry('b', 'Plan'), member('b', 'What we agreed')],
      [entry('c', 'Runner log'), member('c', 'The baseline')]
    ])
  await openPanel()
  chooseCollection('costs')
  await vi.waitFor(() => expect(find('.purpose').textContent).toBe('Why costs rose'))
  await settled()
}
function chooseCollection(id: string) {
  const choice = find<HTMLSelectElement>('#collection')
  choice.value = id
  choice.dispatchEvent(new Event('change'))
}

beforeEach(() => {
  canEdit = true
  answers = {
    'resources.list': () => page([entry('a', 'Guide')]),
    'collections.list': () => ({ ok: true, value: { items: [], workstreams: [], attention: 0 } })
  }
  host.invoke
    .mockReset()
    .mockImplementation(async (command, request) =>
      command === 'panel.projects' ? { canEdit, projects } : answers[command](request)
    )
})

it('keeps the typed name when someone else renamed the resource first', async () => {
  const requests: Request[] = []
  answers['resources.rename'] = (request) => {
    requests.push(request)
    if (request.expectedRevision === 1) {
      return conflict(entry('a', 'Handbook', 2))
    }
    answers['resources.list'] = () => page([entry('a', request.label, 3)])
    return { ok: true, value: { status: 'renamed', entry: entry('a', request.label, 3) } }
  }
  await openPanel()
  press('Rename Guide')
  type('Name', 'My guide')
  confirmRow()

  await vi.waitFor(() => expect(find('[role="alert"]').textContent).toContain('Handbook'))
  expect(input('Name').value).toBe('My guide')
  confirmRow()
  await vi.waitFor(() => expect(rows()).toEqual(['My guide']))
  expect(requests.map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2])
  expect(requests[0].operationId).not.toBe(requests[1].operationId)
})

it('retries a save whose reply was lost as the same operation', async () => {
  const requests: Request[] = []
  answers['resources.save'] = (request) => {
    requests.push(request)
    if (requests.length === 1) {
      throw new Error('disconnected')
    }
    answers['resources.list'] = () => page([entry('b', 'New page'), entry('a', 'Guide')])
    return { ok: true, value: { status: 'saved', entry: entry('b', 'New page') } }
  }
  await openPanel()
  const address = find<HTMLInputElement>('#address')
  address.value = 'https://example.com/b'
  press('Save')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(address.value).toBe('https://example.com/b')
  await settled()
  press('Save')
  await vi.waitFor(() => expect(rows()).toEqual(['New page', 'Guide']))
  expect(requests[1].operationId).toBe(requests[0].operationId)
  expect(address.value).toBe('')
})

it('sends an edited name as a new operation after a lost reply', async () => {
  const requests: Request[] = []
  answers['resources.rename'] = (request) => {
    requests.push(request)
    throw new Error('disconnected')
  }
  await openPanel()
  press('Rename Guide')
  for (const name of ['First', 'Second']) {
    type('Name', name)
    confirmRow()
    await settled()
    confirmRow()
    await settled()
  }
  expect(requests.map(({ label }) => label)).toEqual(['First', 'First', 'Second', 'Second'])
  const ids = requests.map(({ operationId }) => operationId)
  expect(ids[1]).toBe(ids[0])
  expect(ids[3]).toBe(ids[2])
  expect(ids[2]).not.toBe(ids[0])
})

it('clears project names and resources when access is lost', async () => {
  await openCollection()
  host.invoke.mockRejectedValue(new Error('scope_denied'))
  press('Refresh')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(rows()).toEqual([])
  expect(find('#scope').children).toHaveLength(0)
  expect(find('#collection').textContent).not.toContain('Costs')
})

it('names every collection a removal affects, including one added meanwhile', async () => {
  const requests: Request[] = []
  answers['resources.list'] = () => page([entry('a', 'Guide')], [placement('a', 'Costs')])
  answers['resources.unlink'] = (request) => {
    requests.push(request)
    if (requests.length === 1) {
      return {
        ok: false,
        code: 'placements_changed',
        message: '',
        placements: [placement('a', 'Costs'), placement('a', 'Onboarding')],
        associations: []
      }
    }
    answers['resources.list'] = () => page([])
    return { ok: true, value: { status: 'unlinked', id: 'a' } }
  }
  await openPanel()
  press('Remove Guide')
  expect(find('.question').textContent).toContain('Costs')
  expect(requests).toEqual([])
  confirmRow()
  await vi.waitFor(() => expect(find('.question').textContent).toContain('Onboarding'))
  confirmRow()
  await vi.waitFor(() => expect(rows()).toEqual([]))
  expect(requests.map(({ confirmedMemberships }) => confirmedMemberships)).toEqual([
    ['Costs-a'],
    ['Costs-a', 'Onboarding-a']
  ])
})

it('ignores a slow answer for a project that is no longer shown', async () => {
  await openPanel()
  const first = Promise.withResolvers<unknown>()
  answers['resources.list'] = ({ projectKey }) =>
    projectKey === 'project:one' ? first.promise : page([entry('c', 'Folder page')])
  const before = host.invoke.mock.calls.length
  press('Refresh')
  await vi.waitFor(() =>
    expect(host.invoke.mock.calls.slice(before).map(([command]) => command)).toContain(
      'resources.list'
    )
  )
  host.slot({ slotId: 'resources-workspace', projectKey: 'folder:two' })
  await vi.waitFor(() => expect(rows()).toEqual(['Folder page']))
  first.resolve(page([entry('a', 'Guide')]))
  await new Promise((resolve) => setTimeout(resolve))
  expect(rows()).toEqual(['Folder page'])
  expect(find<HTMLSelectElement>('#scope').value).toBe('folder:two')
})

it('names a live resource without linking to it', async () => {
  const live = { ...entry('b', 'Nightly'), source: { kind: 'live', name: 'bld_7f3a' } }
  answers['resources.list'] = () => page([live])
  await openPanel()
  expect(rows()).toEqual([])
  expect(find('#resources').textContent).toContain('NightlyLive resource · bld_7f3a')
})

it('offers a paired reader only copying and tells apart projects with one name', async () => {
  canEdit = false
  await openPanel()
  expect(rows()).toEqual(['Guide'])
  expect(find<HTMLElement>('#save-form').hidden).toBe(true)
  expect(find<HTMLElement>('#new-collection').hidden).toBe(true)
  expect(
    [...document.querySelectorAll('#resources button')].map(({ textContent }) => textContent)
  ).toEqual(['Copy link', 'Copy Quirky link', 'Linked work'])
  expect([...find<HTMLSelectElement>('#scope').options].map(({ text }) => text)).toEqual([
    'App · project',
    'App · folder'
  ])
})

it('moves a row from the keyboard, keeps focus on it and asks again after a conflict', async () => {
  const requests: Request[] = []
  const guide: [Entry, Member] = [entry('a', 'Guide'), member('a', 'Why costs rose')]
  const plan: [Entry, Member] = [entry('b', 'Plan'), member('b', 'What we agreed')]
  const log: [Entry, Member] = [entry('c', 'Runner log'), member('c', 'The baseline')]
  answers['memberships.move'] = (request) => {
    requests.push(request)
    if (request.expectedRevision === 4) {
      answers['collections.read'] = () => collectionPage(5, [log, guide, plan])
      return conflict(collection(5, 3))
    }
    answers['collections.read'] = () => collectionPage(6, [log, plan, guide])
    return { ok: true, value: { status: 'moved', collection: collection(6, 3) } }
  }
  await openCollection()
  expect(button('Move Guide up').disabled).toBe(true)
  button('Move Guide down').focus()
  press('Move Guide down')
  await vi.waitFor(() => expect(document.querySelector('.question')).not.toBeNull())
  expect(find('.question').textContent).toContain('Move “Guide” after “Plan”?')
  expect(rows()).toEqual(['Runner log', 'Guide', 'Plan'])
  expect(document.activeElement).toBe(find('#resources [data-control="save"]'))
  confirmRow()
  await vi.waitFor(() => expect(rows()).toEqual(['Runner log', 'Plan', 'Guide']))
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Moved.'))
  expect(document.activeElement).toBe(button('Move Guide up'))
  expect(requests.map(({ id, after, expectedRevision }) => [id, after, expectedRevision])).toEqual([
    ['in-a', 'in-b', 4],
    ['in-a', 'in-b', 5]
  ])
})

it('loads the next page to move the last loaded row down', async () => {
  const requests: Request[] = []
  const guide: [Entry, Member] = [entry('a', 'Guide'), member('a', 'Why costs rose')]
  const plan: [Entry, Member] = [entry('b', 'Plan'), member('b', 'What we agreed')]
  answers['collections.read'] = ({ cursor }) => {
    const { ok, value } = collectionPage(4, [cursor ? plan : guide])
    return { ok, value: { ...value, nextCursor: cursor ? null : 'second-page' } }
  }
  answers['memberships.move'] = (request) => {
    requests.push(request)
    answers['collections.read'] = () => collectionPage(5, [plan, guide])
    return { ok: true, value: { status: 'moved', collection: collection(5, 2) } }
  }
  await openCollection()
  expect(rows()).toEqual(['Guide'])
  press('Move Guide down')
  await vi.waitFor(() => expect(rows()).toEqual(['Plan', 'Guide']))
  expect(requests.map(({ id, after, expectedRevision }) => [id, after, expectedRevision])).toEqual([
    ['in-a', 'in-b', 4]
  ])
})

it('keeps the typed address when the collection was deleted before the save', async () => {
  answers['resources.save'] = () => {
    const gone = { ok: false, code: 'not_found', message: '' }
    answers['collections.read'] = () => gone
    return gone
  }
  await openCollection()
  find<HTMLInputElement>('#address').value = 'https://example.com/b'
  find<HTMLInputElement>('#purpose').value = 'Compare both'
  press('Save')
  await vi.waitFor(() =>
    expect(find('#feedback').textContent).toBe('This collection was deleted somewhere else.')
  )
  expect(find<HTMLSelectElement>('#collection').value).toBe('')
  expect(find<HTMLInputElement>('#address').value).toBe('https://example.com/b')
})

it('moves a dragged row before the one it is dropped on', async () => {
  const requests: Request[] = []
  answers['memberships.move'] = (request) => {
    requests.push(request)
    return { ok: true, value: { status: 'moved', collection: collection(5, 3) } }
  }
  await openCollection()
  const [, second, last] = document.querySelectorAll('#resources > li')
  const grip = last.querySelector<HTMLElement>('.grip')!
  grip.setPointerCapture = () => {}
  second.getBoundingClientRect = () => new DOMRect(0, 40, 100, 40)
  const over = vi.spyOn(document, 'elementFromPoint').mockReturnValue(second)
  const pointer = (name: string, clientY: number) =>
    grip.dispatchEvent(
      new PointerEvent(name, { isPrimary: true, button: 0, pointerId: 1, clientX: 5, clientY })
    )
  pointer('pointerdown', 90)
  pointer('pointermove', 70)
  expect(second.className).toBe('drop-after')
  pointer('pointermove', 45)
  expect(second.className).toBe('drop-before')
  pointer('pointerup', 45)
  over.mockRestore()
  await vi.waitFor(() =>
    expect(requests.map(({ id, after }) => [id, after])).toEqual([['in-c', 'in-a']])
  )
})

it('keeps an edit when its collection text changed or the resource was removed elsewhere', async () => {
  const requests: Request[] = []
  answers['memberships.update'] = (request) => {
    requests.push(request)
    return request.expectedRevision === 1
      ? conflict(member('a', 'Their reason', 2))
      : { ok: false, code: 'not_found', message: '' }
  }
  await openCollection()
  press('Edit Guide in this collection')
  type('Why it matters here', 'My reason')
  confirmRow()
  await vi.waitFor(() => expect(find('.purpose').textContent).toBe('Their reason'))
  expect(input('Why it matters here').value).toBe('My reason')
  await settled()
  confirmRow()
  await vi.waitFor(() => expect(find('.problem').textContent).toContain('copy'))
  expect(input('Why it matters here').value).toBe('My reason')
  expect(document.querySelector('#resources [data-control="save"]')).toBeNull()

  answers['collections.read'] = () =>
    collectionPage(5, [[entry('b', 'Plan'), member('b', 'What we agreed')]])
  press('Refresh')
  await vi.waitFor(() => expect(rows()).toEqual(['Guide', 'Plan']))
  expect(input('Why it matters here').value).toBe('My reason')
  chooseCollection('')
  expect(find('#feedback').textContent).toContain('open edit')
  expect(find<HTMLSelectElement>('#collection').value).toBe('costs')
  press('Close')
  await vi.waitFor(() => expect(rows()).toEqual(['Plan']))
})

it('brings an unsaved note back when the panel is opened again', async () => {
  const requests: Request[] = []
  answers['resources.annotate'] = (request) => {
    requests.push(request)
    return conflict(entry('a', 'Guide', 9))
  }
  await openPanel()
  press('Shared note for Guide')
  type('What it is', 'The July baseline')
  const view = JSON.parse(JSON.stringify(host.view.capture()))

  answers['resources.list'] = () => page([entry('a', 'Guide', 9)])
  await openPanel()
  host.view.restore(view)
  await vi.waitFor(() => expect(input('What it is').value).toBe('The July baseline'))
  confirmRow()
  await vi.waitFor(() => expect(requests).toHaveLength(1))
  expect(requests[0].expectedRevision).toBe(1)
})

it('adds the chosen resources in one request and retries a lost reply as the same one', async () => {
  const requests: Request[] = []
  answers['resources.list'] = () =>
    page(
      [entry('a', 'Guide'), entry('d', 'Workflow'), entry('e', 'Dashboard')],
      [{ ...placement('a', 'Costs'), collectionId: 'costs' }]
    )
  answers['collections.add'] = (request) => {
    requests.push(request)
    if (requests.length === 1) {
      throw new Error('disconnected')
    }
    return { ok: true, value: { status: 'added', collection: collection(5, 5), memberships: [] } }
  }
  await openCollection()
  press('Add saved resources')
  await vi.waitFor(() =>
    expect(
      [...document.querySelectorAll('.choices .choice')].map((label) => label.textContent)
    ).toEqual(['Workflow', 'Dashboard'])
  )
  document
    .querySelectorAll<HTMLInputElement>('.choices .choice input')
    .forEach((box) => box.click())
  press('Add selected')
  expect(find('#feedback').textContent).toBe('Say why they matter in this collection.')
  expect(requests).toEqual([])
  type('Why they matter here', 'Runner minutes')
  press('Add selected')
  await vi.waitFor(() => expect(requests).toHaveLength(1))
  await settled()
  press('Add selected')
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Added 2 to “Costs”.'))
  expect(requests[0]).toMatchObject({
    id: 'costs',
    expectedRevision: 4,
    members: [
      { resourceId: 'd', purpose: 'Runner minutes' },
      { resourceId: 'e', purpose: 'Runner minutes' }
    ]
  })
  expect(requests[1]).toEqual(requests[0])
})

it('shows and copies markup as plain text', async () => {
  const markup =
    '<img src=x onerror="alert(1)"><script>alert(2)</script>\n[go](javascript:alert(3))'
  const copied: string[] = []
  document.execCommand = (command) => {
    copied.push(`${command}: ${find<HTMLTextAreaElement>('body > textarea').value}`)
    return true
  }
  answers['resources.list'] = () =>
    page([
      {
        ...entry('s', markup),
        source: { kind: 'snippet', name: markup, text: markup },
        guidance: { description: markup, assumption: null, sourceRevision: null, editedAt: 0 }
      }
    ])
  await openPanel()
  expect(document.querySelectorAll('#resources img, #resources script, #resources a')).toHaveLength(
    0
  )
  expect(find('.snippet').textContent).toBe(markup)
  expect(find('.note').textContent).toContain(markup)
  find<HTMLButtonElement>('#resources [data-control="copy"]').click()
  expect(copied).toEqual([`copy: ${markup}`])
  expect(document.querySelector('body > textarea')).toBeNull()
})

it('drops what a paired device was reading when it looks away, and reads again when it is back', async () => {
  canEdit = false
  await openPanel()
  let reply = (_page: object) => {}
  answers['resources.list'] = () => new Promise((resolve) => (reply = resolve))
  const before = reply
  press('Refresh')
  await vi.waitFor(() => expect(reply).not.toBe(before))

  host.hide()
  reply(page([entry('b', 'Removed since')]))
  await settled()
  expect(rows()).toEqual(['Guide'])

  answers['resources.list'] = () => page([entry('c', 'Plan')])
  host.reveal()
  await vi.waitFor(() => expect(rows()).toEqual(['Plan']))
})

it('tells only a paired device where to edit and open what it can just read', async () => {
  const live = { ...entry('b', 'Nightly'), source: { kind: 'live', name: 'bld_7f3a' } }
  answers['resources.list'] = () => page([entry('a', 'Guide'), live])
  const handoffs = () =>
    [...document.querySelectorAll('#resources li')].map((row) =>
      row.textContent?.includes('Open this in Quirky on the computer that has it.')
    )
  await openPanel()
  expect(find<HTMLElement>('#desktop-only').hidden).toBe(true)
  expect(handoffs()).toEqual([false, false])

  canEdit = false
  await openPanel()
  expect(find<HTMLElement>('#desktop-only').hidden).toBe(false)
  expect(handoffs()).toEqual([false, true])
})
