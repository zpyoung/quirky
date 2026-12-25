// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = Record<string, unknown>
type Target = { slotId: string; projectKey: string; workspaceKey?: string; resourceId?: string }

const host = vi.hoisted(() => ({
  slot: (_target: Target) => {},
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
  registerView: () => {}
}))

const GUIDE = 'res_00000000-0000-4000-8000-00000000000a'
const ROUTE = `quirky://resources/${GUIDE}`
const ok = (value: object) => ({ ok: true, value })
const entry = (id: string, label: string) => ({
  id,
  revision: 1,
  source: { kind: 'link', name: `example.com/${id}`, url: `https://example.com/${id}` },
  user: { label },
  guidance: null,
  pinnedAt: null,
  binding: { revision: 1, sourceRevision: null, boundAt: 1 }
})
const usedIn = (name: string) => ({
  route: `quirky://resources/${name}`,
  kind: 'collection',
  id: name.toLowerCase(),
  name,
  basis: 'curated'
})
const result = (title: string, more: object = {}) => ({
  route: ROUTE,
  projectKey: 'folder:two',
  project: 'Notes',
  id: GUIDE,
  title,
  source: { kind: 'link' },
  collectionId: null,
  matches: [],
  uses: [],
  useCount: 0,
  ...more
})
const found = (items: object[], total = items.length, nextCursor: string | null = null) =>
  ok({ items, total, nextCursor })

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!
    .click()
const titles = () =>
  [...document.querySelectorAll('#results .result')].map(({ textContent }) => textContent)
const rows = () => [...document.querySelectorAll('#resources a')].map((link) => link.textContent)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const settled = () => vi.waitFor(() => expect(find('main').hasAttribute('aria-busy')).toBe(false))
function type(query: string) {
  find<HTMLInputElement>('#query').value = query
  find('#query').dispatchEvent(new Event('input'))
  find('#query').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
}
function choose(selector: string, value: string) {
  find<HTMLSelectElement>(selector).value = value
  find(selector).dispatchEvent(new Event('change'))
}

let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}

beforeEach(() => {
  answers = {
    'resources.list': ({ only }) =>
      ok({
        items: [entry(GUIDE, 'Guide'), ...(only ? [] : [entry('b', 'Plan')])],
        placements: [],
        associations: [],
        inherited: [],
        starts: [],
        health: [],
        nextCursor: null
      }),
    'collections.list': () =>
      ok({
        items: [{ id: 'costs', name: 'Costs', revision: 1, size: 1 }],
        workstreams: [],
        attention: 0
      }),
    'collections.read': () =>
      ok({
        collection: { id: 'costs', name: 'Costs', revision: 1, size: 1 },
        items: [],
        placements: [],
        associations: [],
        inherited: [],
        starts: [],
        health: [],
        nextCursor: null
      })
  }
  const projects = [
    { key: 'project:one', label: 'App', group: null, kind: 'project' },
    { key: 'folder:two', label: 'Notes', group: null, kind: 'folder' }
  ]
  host.invoke
    .mockReset()
    .mockImplementation(async (command, input) =>
      command === 'panel.projects' ? { canEdit: true, projects } : answers[command](input)
    )
})

it('shows the last search when an earlier one answers later', async () => {
  const slow = Promise.withResolvers<unknown>()
  answers['resources.search'] = ({ query }) =>
    query === 'first' ? slow.promise : found([result('Second')])
  await openPanel()
  type('first')
  type('second')
  await vi.waitFor(() => expect(titles()).toEqual(['Second']))
  slow.resolve(found([result('First')]))
  await new Promise((resolve) => setTimeout(resolve))
  expect(titles()).toEqual(['Second'])
  expect(find('#feedback').textContent).toBe('1 of 1 results')
  type('')
  expect(find('#results').hidden).toBe(true)
  expect(rows()).toEqual(['Guide', 'Plan'])
})

it('says why something matched and loads the rest of the results and uses', async () => {
  const matches = [
    { field: 'name', excerpt: 'Guide', use: null },
    { field: 'note', excerpt: 'The July baseline', use: null },
    { field: 'use', excerpt: 'Day two', use: 'Onboarding' }
  ]
  answers['resources.search'] = ({ cursor }) =>
    cursor
      ? found([result('Plan', { id: 'b' })], 2)
      : found([result('Guide', { matches, uses: [usedIn('Costs')], useCount: 3 })], 2, 'next')
  answers['resources.backlinks'] = () =>
    ok({ items: ['Costs', 'Onboarding', 'Review'].map(usedIn), total: 3, nextCursor: null })
  await openPanel()
  type('guide')
  await vi.waitFor(() => expect(titles()).toEqual(['Guide']))
  expect(
    [...document.querySelectorAll('#results .detail')].map((node) => node.textContent)
  ).toEqual(['Shared note The July baseline', 'In “Onboarding” Day two'])
  expect(find('#results .meta').textContent).toBe('Notes · Link')
  press('2 more')
  await vi.waitFor(() => expect(find('[data-uses]').textContent).toBe('In Costs Onboarding Review'))
  find('#more-results').click()
  await vi.waitFor(() => expect(titles()).toEqual(['Guide', 'Plan']))
  expect(sent('resources.search').map(({ cursor }) => cursor)).toEqual([undefined, 'next'])
  expect(find('#more-results').hidden).toBe(true)
})

it('keeps linked and started work apart from collections and searches one Workstream', async () => {
  const cutover = { ...usedIn('Cutover'), kind: 'workstream', id: 'ws_one', associationId: 'lnk_a' }
  const checkout = { ...usedIn('app'), kind: 'worktree', id: 'lnk_b', associationId: 'lnk_b' }
  const agent = { ...usedIn('main'), kind: 'session', id: 's1', route: null }
  const uses = [checkout, usedIn('Costs'), cutover, agent]
  answers['collections.list'] = () =>
    ok({ items: [], workstreams: [{ id: 'ws_one', name: 'Cutover' }], attention: 0 })
  answers['resources.search'] = () => found([result('Guide', { uses, useCount: 4 })])
  answers['associations.open'] = () => ok({ opened: false, state: 'missing' })
  await openPanel()
  type('guide')
  await vi.waitFor(() => expect(titles()).toEqual(['Guide']))
  expect(find('[data-uses]').textContent).toBe(
    'In Costs Linked to app Cutover Used in Agent in main'
  )
  expect(
    [...document.querySelectorAll('[data-uses] button')].map((node) => node.textContent)
  ).toEqual(['Costs', 'Cutover', 'Agent in main'])
  press('Cutover')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(sent('associations.open')).toEqual([{ projectKey: 'folder:two', id: 'lnk_a' }])

  expect(find('#search-workstream').hidden).toBe(true)
  choose('#search-in', 'workstream')
  await vi.waitFor(() => expect(sent('resources.search')).toHaveLength(2))
  expect(find('#search-workstream').hidden).toBe(false)
  expect(sent('resources.search')[1]).toMatchObject({
    projectKeys: ['project:one'],
    association: { kind: 'workstream', id: 'ws_one' }
  })
})

it('limits a search to the open collection, workspace or chosen projects', async () => {
  answers['resources.search'] = () => found([])
  await openPanel()
  const workspace = 'worktree:app::/work/app'
  host.slot({ slotId: 'resources-workspace', projectKey: 'project:one', workspaceKey: workspace })
  await settled()
  choose('#collection', 'costs')
  await settled()
  type('guide')
  for (const place of ['project', 'collection', 'workspace', 'chosen']) {
    choose('#search-in', place)
  }
  expect(find('#feedback').textContent).toBe('Choose at least one project to search.')
  find('#search-projects input[value="folder:two"]').click()
  expect(sent('resources.search')).toEqual([
    { query: 'guide' },
    { query: 'guide', projectKeys: ['project:one'] },
    {
      query: 'guide',
      projectKeys: ['project:one'],
      association: { kind: 'collection', id: 'costs' }
    },
    {
      query: 'guide',
      projectKeys: ['project:one'],
      association: { kind: 'workspace', id: workspace }
    },
    { query: 'guide', projectKeys: ['folder:two'] }
  ])
})

it('opens a copied link in its own project and says so when it no longer works', async () => {
  answers['resources.search'] = () => found([result('Guide')])
  await openPanel()
  const follow = () =>
    host.slot({ slotId: 'resources-workspace', projectKey: 'project:one', resourceId: ROUTE })
  follow()
  await vi.waitFor(() => expect(rows()).toEqual(['Guide']))
  expect(sent('resources.search')).toEqual([{ query: ROUTE }])
  expect(find<HTMLSelectElement>('#scope').value).toBe('folder:two')
  expect(sent('resources.list').at(-1)).toMatchObject({ projectKey: 'folder:two', only: GUIDE })
  press('Show all')
  await vi.waitFor(() => expect(rows()).toEqual(['Guide', 'Plan']))

  answers['resources.search'] = () => found([])
  follow()
  await vi.waitFor(() => expect(find('#feedback').textContent).toContain('This link doesn'))
  expect(rows()).toEqual(['Guide', 'Plan'])
})

it('drops results when the shared projects can no longer be read', async () => {
  answers['resources.search'] = () => found([result('Unannounced')])
  await openPanel()
  type('unannounced')
  await vi.waitFor(() => expect(titles()).toEqual(['Unannounced']))
  host.invoke.mockRejectedValue(new Error('scope_denied'))
  press('Refresh')
  await vi.waitFor(() => expect(find('#feedback').getAttribute('role')).toBe('alert'))
  expect(document.body.textContent).not.toContain('Unannounced')
})
