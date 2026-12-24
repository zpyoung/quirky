// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Entry = {
  id: string
  revision: number
  source: { kind: string; name: string; url?: string }
  user: { label: string | null }
}
type Request = { projectKey: string; operationId: string; expectedRevision: number; label: string }
type Slot = (target: { slotId: string; projectKey: string }) => void

const host = vi.hoisted(() => ({
  slot: (_target: { slotId: string; projectKey: string }) => {},
  invoke: vi.fn<(command: string, input: Request) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: host.invoke,
  onPanelSlot: (handler: Slot) => {
    host.slot = handler
  },
  registerView: vi.fn()
}))

const entry = (id: string, name: string, revision = 1): Entry => ({
  id,
  revision,
  source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
  user: { label: name }
})
const projects = [
  { key: 'project:one', label: 'App', group: null, kind: 'project' },
  { key: 'folder:two', label: 'App', group: null, kind: 'folder' }
]
const page = (items: Entry[]) => ({ ok: true, value: { items, nextCursor: null } })
const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)!
    .click()
const rows = () => [...document.querySelectorAll('#resources a')].map((link) => link.textContent)

let canEdit: boolean
let answers: Record<string, (input: Request) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await vi.waitFor(() => expect(find('main').hasAttribute('aria-busy')).toBe(false))
}

beforeEach(() => {
  canEdit = true
  answers = { 'resources.list': () => page([entry('a', 'Guide')]) }
  host.invoke
    .mockReset()
    .mockImplementation(async (command, input) =>
      command === 'panel.projects' ? { canEdit, projects } : answers[command](input)
    )
})

it('keeps the typed name when someone else renamed the resource first', async () => {
  const requests: Request[] = []
  answers['resources.rename'] = (input) => {
    requests.push(input)
    return input.expectedRevision === 1
      ? { ok: false, code: 'revision_conflict', message: '', current: entry('a', 'Handbook', 2) }
      : { ok: true, value: { status: 'renamed', entry: entry('a', input.label, 3) } }
  }
  await openPanel()
  press('Rename Guide')
  const input = find<HTMLInputElement>('#resources input')
  input.value = 'My guide'
  input.dispatchEvent(new Event('input'))
  find<HTMLButtonElement>('#resources .primary').click()

  await vi.waitFor(() => expect(find('[role="alert"]').textContent).toContain('Handbook'))
  expect(find<HTMLInputElement>('#resources input').value).toBe('My guide')
  find<HTMLButtonElement>('#resources .primary').click()
  await vi.waitFor(() => expect(rows()).toEqual(['My guide']))
  expect(requests.map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2])
  expect(requests[0].operationId).not.toBe(requests[1].operationId)
})

it('retries a save whose reply was lost as the same operation', async () => {
  const requests: Request[] = []
  answers['resources.save'] = (input) => {
    requests.push(input)
    if (requests.length === 1) {
      throw new Error('disconnected')
    }
    return { ok: true, value: { status: 'saved', entry: entry('b', 'New page') } }
  }
  await openPanel()
  const address = find<HTMLInputElement>('#address')
  address.value = 'https://example.com/b'
  press('Save')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(address.value).toBe('https://example.com/b')
  press('Save')
  await vi.waitFor(() => expect(rows()).toEqual(['New page', 'Guide']))
  expect(requests[1].operationId).toBe(requests[0].operationId)
  expect(address.value).toBe('')
})

it('sends an edited name as a new operation after a lost reply', async () => {
  const requests: Request[] = []
  answers['resources.rename'] = (input) => {
    requests.push(input)
    throw new Error('disconnected')
  }
  await openPanel()
  press('Rename Guide')
  const rename = async (name: string) => {
    const input = find<HTMLInputElement>('#resources input')
    input.value = name
    input.dispatchEvent(new Event('input'))
    const save = find<HTMLButtonElement>('#resources .primary')
    save.click()
    await vi.waitFor(() => expect(find<HTMLButtonElement>('#save').disabled).toBe(false))
    save.click()
    await vi.waitFor(() => expect(find<HTMLButtonElement>('#save').disabled).toBe(false))
  }
  await rename('First')
  await rename('Second')
  expect(requests.map(({ label }) => label)).toEqual(['First', 'First', 'Second', 'Second'])
  const ids = requests.map(({ operationId }) => operationId)
  expect(ids[1]).toBe(ids[0])
  expect(ids[3]).toBe(ids[2])
  expect(ids[2]).not.toBe(ids[0])
})

it('clears project names and resources when access is lost', async () => {
  await openPanel()
  host.invoke.mockRejectedValue(new Error('scope_denied'))
  press('Refresh')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(rows()).toEqual([])
  expect(find('#scope').children).toHaveLength(0)
})

it('removes a resource only after it is confirmed', async () => {
  answers['resources.unlink'] = () => ({ ok: true, value: { status: 'unlinked', id: 'a' } })
  await openPanel()
  press('Remove Guide')
  expect(host.invoke.mock.calls.map(([command]) => command)).not.toContain('resources.unlink')
  press('Remove')
  await vi.waitFor(() => expect(rows()).toEqual([]))
})

it('ignores a slow answer for a project that is no longer shown', async () => {
  await openPanel()
  const first = Promise.withResolvers<unknown>()
  answers['resources.list'] = ({ projectKey }) =>
    projectKey === 'project:one' ? first.promise : page([entry('c', 'Folder page')])
  press('Refresh')
  await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledTimes(4))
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

it('offers no edits to a paired reader and tells apart projects with one name', async () => {
  canEdit = false
  await openPanel()
  expect(rows()).toEqual(['Guide'])
  expect(find<HTMLElement>('#save-form').hidden).toBe(true)
  expect(document.querySelectorAll('#resources button')).toHaveLength(0)
  expect([...find<HTMLSelectElement>('#scope').options].map(({ text }) => text)).toEqual([
    'App · project',
    'App · folder'
  ])
})
