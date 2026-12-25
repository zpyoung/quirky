// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = {
  view?: string
  action?: string
  workstreamId?: string
  payload?: { operationId: string; workstreamId: string }
}
type Target = { slotId: string; projectKey: string; resourceId: string }

const host = vi.hoisted(() => ({
  slot: (_target: Target) => {},
  invoke: vi.fn<(command: string, input: Input) => Promise<unknown>>()
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: host.invoke,
  registerView: () => {},
  onPanelShown: () => () => {},
  onPanelSlot: (handler: typeof host.slot) => {
    host.slot = handler
  }
}))

const PROJECT = 'project:service'
const workstream = (id: string, name: string, status = 'active') => ({
  id,
  name,
  status,
  homeWorkspaceId: null,
  orchestratorSessionId: null,
  lifecycleEpoch: 1,
  revision: 1,
  members: [],
  sessions: [],
  todos: [],
  rules: [],
  decisions: []
})
const linked = (id: string, name: string, purpose: string) => ({
  id: `lnk_${id}`,
  basis: 'linked',
  subject: { kind: 'resource', id, name, sourceKind: 'link' },
  purpose,
  note: null,
  revision: 1
})
const page = (items: object[], canLink = true) => ({
  ok: true,
  value: { items, total: items.length, nextCursor: null },
  canEdit: true,
  canLink
})

const section = () => document.querySelector<HTMLElement>('.ws-resources')!
const group = (name: string) => section().querySelector(`[aria-label="${name}"]`)?.textContent
const labelled = <T extends HTMLElement>(name: string) =>
  section().querySelector<T>(`[aria-label="${name}"]`)!
function press(name: string, within: ParentNode = section()) {
  const button = [...within.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
  button!.click()
}
function type(name: string, text: string) {
  const input = labelled<HTMLInputElement>(name)
  input.value = text
  input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'))
}
const actions = (action: string) =>
  host.invoke.mock.calls.flatMap(([, input]) => (input.action === action ? [input.payload!] : []))

let resources: (input: Input) => unknown
let act: (input: Input) => unknown

async function openPanel() {
  const html = readFileSync('plugins/workstreams/src/ui/workstreams.html', 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('../../plugins/workstreams/src/ui/workstreams.js')
  await vi.waitFor(() => expect(section()).toBeTruthy())
}

beforeEach(() => {
  const active = [workstream('ws_one', 'Checkout cutover'), workstream('ws_two', 'Runner costs')]
  const archived = [workstream('ws_old', 'Old rollout', 'archived')]
  resources = () => page([linked('guide', 'Guide', 'Rollback plan')])
  act = () => ({ ok: true, value: { status: 'linked' } })
  host.invoke.mockReset().mockImplementation(async (command, input) => {
    if (command === 'panel.projects') {
      return { projects: [{ key: PROJECT, label: 'Service' }] }
    }
    if (command === 'panel.action') {
      return act(input)
    }
    switch (input.view) {
      case 'resources':
        return resources(input)
      case 'resource-candidates':
        return {
          ok: true,
          value: { items: [{ kind: 'collection', id: 'costs', name: 'Costs', size: 2 }], total: 1 }
        }
      case 'detail':
        return { workstream: active.find(({ id }) => id === input.workstreamId), progress: null }
      default:
        return { active, archived }
    }
  })
})

it('keeps links, observed use and verified input apart', async () => {
  resources = () =>
    page([
      linked('guide', 'Guide', 'Rollback plan'),
      {
        ...linked('log', 'Runner log', 'Read by an agent'),
        basis: 'observed',
        health: { state: 'changed', reason: 'edited', checkedAt: 1 }
      }
    ])
  await openPanel()
  await vi.waitFor(() => expect(group('Linked')).toContain('Guide'))
  expect(group('Linked')).not.toContain('Runner log')
  expect(group('Observed use')).toContain('Runner log')
  expect(group('Observed use')).toContain('Changed after it was saved.')
  expect(group('Verified input')).toContain('No input is recorded as verified.')
  expect(section().querySelectorAll('[aria-label^="Remove link to"]')).toHaveLength(1)
})

it('links a chosen collection with one operation, however often its reply is lost', async () => {
  let attempts = 0
  act = () => {
    attempts += 1
    if (attempts === 1) {
      throw new Error('disconnected')
    }
    resources = () => page([linked('costs', 'Costs', 'July baseline')])
    return { ok: true, value: { status: 'linked' } }
  }
  await openPanel()
  await vi.waitFor(() => expect(group('Linked')).toContain('Guide'))
  press('Link a resource')
  press('Link')
  expect(section().querySelector('[role="alert"]')?.textContent).toBe(
    'Choose a resource or collection.'
  )
  await vi.waitFor(() => expect(labelled('Resource or collection').textContent).toContain('Costs'))
  type('Resource or collection', '["collection","costs"]')
  type('Why it matters for this work', 'July baseline')
  press('Link')
  await vi.waitFor(() =>
    expect(section().querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach")
  )
  press('Link')
  await vi.waitFor(() => expect(section().querySelector('[role="status"]')).toBeTruthy())
  expect(group('Linked')).toContain('July baseline')
  const [first, second] = actions('resource.link')
  expect(second).toEqual(first)
  expect(first).toMatchObject({
    workstreamId: 'ws_one',
    subject: { kind: 'collection', id: 'costs' },
    purpose: 'July baseline',
    note: null
  })
})

it('asks before it removes a link', async () => {
  act = () => {
    resources = () => page([])
    return { ok: true, value: { status: 'removed' } }
  }
  await openPanel()
  await vi.waitFor(() => expect(group('Linked')).toContain('Guide'))
  press('Remove link to Guide')
  expect(actions('resource.unlink')).toEqual([])
  press('Remove link')
  await vi.waitFor(() => expect(group('Linked')).toContain('Nothing is linked yet.'))
  expect(actions('resource.unlink')).toMatchObject([
    { workstreamId: 'ws_one', id: 'lnk_guide', expectedRevision: 1 }
  ])
})

it('leaves the rest of the page alone while Project Resources is off', async () => {
  resources = () => ({ ok: false, code: 'unavailable' })
  await openPanel()
  await vi.waitFor(() => expect(section().textContent).toContain('turn on Project Resources'))
  expect(document.querySelector('#ws-root')!.textContent).toContain('Checkout cutover')
  resources = () => page([])
  press('Try again')
  await vi.waitFor(() => expect(group('Linked')).toContain('Nothing is linked yet.'))
})

it('opens the Workstream that a link names, in the archive if it was closed', async () => {
  resources = ({ workstreamId }) =>
    page([linked('guide', 'Guide', `For ${workstreamId}`)], workstreamId !== 'ws_old')
  await openPanel()
  const open = (id: string) =>
    host.slot({
      slotId: 'workstreams-workspace',
      projectKey: PROJECT,
      resourceId: `workstream:${id}`
    })
  open('ws_two')
  await vi.waitFor(() => expect(group('Linked')).toContain('For ws_two'))
  open('ws_old')
  await vi.waitFor(() => expect(group('Linked')).toContain('For ws_old'))
  expect(document.querySelector('[data-tab="archive"]')!.getAttribute('aria-selected')).toBe('true')
  expect([...section().querySelectorAll('button')].map((node) => node.textContent)).toEqual([
    'Remove link'
  ])
})
