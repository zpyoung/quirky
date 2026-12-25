// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

type Input = {
  operationId: string
  id: string
  expectedRevision: number
  subject: { kind: string; id: string }
  target: { kind: string; id: string }
  purpose: string
  note: string | null
  confirmedAssociations: string[]
}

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

const ok = (value: object) => ({ ok: true, value })
const linkTo = (id: string, name: string, state = 'active', more: object = {}) => ({
  association: {
    id: `lnk_${id}`,
    target: { kind: 'workstream', id, name },
    purpose: `For ${name}`,
    note: null,
    revision: 1,
    ...more
  },
  state
})
const place = (id: string, name: string, subject = { kind: 'resource', id: 'a' }) => ({
  id: `lnk_${id}`,
  subject,
  kind: 'workstream',
  name
})

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const press = (name: string) =>
  [...document.querySelectorAll('button')]
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)!
    .click()
const buttons = (selector: string) =>
  [...document.querySelectorAll(`${selector} button`)].map(({ textContent }) => textContent)
const sent = (command: string) =>
  host.invoke.mock.calls.filter(([name]) => name === command).map(([, input]) => input)
const links = () => [...document.querySelectorAll<HTMLElement>('[data-link]')]
const settled = () => vi.waitFor(() => expect(find('main').hasAttribute('aria-busy')).toBe(false))
function type(control: string, text: string) {
  const input = find<HTMLInputElement>(`[data-control="${control}"]`)
  input.value = text
  input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input'))
}

let canEdit: boolean
let linked: ReturnType<typeof linkTo>[]
let answers: Record<string, (input: Input) => unknown>

async function openPanel() {
  const html = readFileSync(join(import.meta.dirname, 'resources.html'), 'utf8')
  document.body.innerHTML = html.replace(/<!--[^]*?-->/g, '')
  vi.resetModules()
  await import('./resources.js')
  await settled()
}
async function openLinks() {
  await openPanel()
  press('What Guide is linked to')
  await vi.waitFor(() => expect(find('.linked').textContent).not.toBe(''))
}

beforeEach(() => {
  canEdit = true
  linked = [linkTo('one', 'Checkout cutover')]
  const guide = {
    id: 'a',
    revision: 1,
    source: { kind: 'link', name: 'example.com', url: 'https://example.com' },
    user: { label: 'Guide' },
    guidance: null,
    pinnedAt: null,
    binding: { revision: 1, sourceRevision: null, boundAt: 1 }
  }
  answers = {
    'resources.list': () =>
      ok({
        items: [guide],
        placements: [],
        associations: linked.map(({ association: { target } }) => place(target.id, target.name)),
        inherited: [],
        starts: [],
        health: [],
        nextCursor: null
      }),
    'collections.list': () => ok({ items: [], workstreams: [], attention: 0 }),
    'associations.list': () => ok({ items: linked, total: linked.length, nextCursor: null }),
    'associations.targets': () =>
      ok({
        places: [{ kind: 'project', id: 'project:one', name: 'App' }],
        workstreams: [{ id: 'two', name: 'Runner costs' }]
      })
  }
  const projects = [{ key: 'project:one', label: 'App', group: null, kind: 'project' }]
  host.invoke
    .mockReset()
    .mockImplementation(async (command, input) =>
      command === 'panel.projects' ? { canEdit, projects } : answers[command]!(input)
    )
})

it('says what happened to each target and only opens one that is there', async () => {
  linked = [
    linkTo('one', 'Checkout cutover', 'archived'),
    linkTo('two', 'Runner costs', 'missing'),
    linkTo('three', 'Billing', 'unavailable')
  ]
  answers['associations.open'] = () => ok({ opened: true, state: 'available' })
  await openLinks()
  expect(links().map(({ textContent }) => textContent)).toEqual([
    expect.stringContaining('Workstream · Archived'),
    expect.stringContaining('Workstream · No longer there'),
    expect.stringContaining("Workstream · Couldn't check this now")
  ])
  expect(document.querySelectorAll('[data-link] .result')).toHaveLength(1)
  press('Checkout cutover')
  await vi.waitFor(() => expect(sent('associations.open')).toMatchObject([{ id: 'lnk_one' }]))
})

it('links to a Workstream once, even when the first reply was lost', async () => {
  answers['associations.link'] = (input) => {
    if (sent('associations.link').length === 1) {
      throw new Error('disconnected')
    }
    const added = linkTo('two', 'Runner costs', 'active', { purpose: input.purpose })
    linked = [...linked, added]
    return ok({ status: 'linked', association: added.association })
  }
  await openLinks()
  press('Link to work')
  await vi.waitFor(() => expect(find('[data-control="link-target"]').textContent).toContain('App'))
  find('[data-control="link-save"]').click()
  expect(find('#feedback').textContent).toBe('Choose what to link to.')
  type('link-target', '["workstream","two"]')
  type('link-purpose', 'July baseline')
  find('[data-control="link-save"]').click()
  await vi.waitFor(() => expect(find<HTMLButtonElement>('#save').disabled).toBe(false))
  find('[data-control="link-save"]').click()
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Link saved.'))
  const [first, second] = sent('associations.link')
  expect(second).toEqual(first)
  expect(first).toMatchObject({
    subject: { kind: 'resource', id: 'a' },
    target: { kind: 'workstream', id: 'two' },
    purpose: 'July baseline',
    note: null
  })
  expect(links()).toHaveLength(2)
  expect(find('[data-links]').textContent).toBe('Linked to Checkout cutover and Runner costs')
})

it('keeps typed text when the link changed somewhere else, and saves over it on request', async () => {
  answers['associations.update'] = ({ expectedRevision, purpose }) => {
    if (expectedRevision === 1) {
      const theirs = { purpose: 'Their reason', revision: 2 }
      linked = [linkTo('one', 'Checkout cutover', 'active', theirs)]
      const current = linked[0]!.association
      return { ok: false, code: 'revision_conflict', message: '', current }
    }
    linked = [linkTo('one', 'Checkout cutover', 'active', { purpose, revision: 3 })]
    return ok({ status: 'updated', association: linked[0]!.association })
  }
  await openLinks()
  press('Edit the link to Checkout cutover')
  type('link-purpose', 'My reason')
  expect(document.querySelector('[data-control="link-close"]')).toBeNull()
  find('[data-control="link-save"]').click()
  await vi.waitFor(() => expect(links()[0]!.textContent).toContain('Their reason'))
  expect(find<HTMLInputElement>('[data-control="link-purpose"]').value).toBe('My reason')
  press('Refresh')
  await settled()
  expect(find<HTMLInputElement>('[data-control="link-purpose"]').value).toBe('My reason')
  find('[data-control="link-save"]').click()
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Link saved.'))
  expect(links()[0]!.textContent).toContain('My reason')
})

it('asks before it removes a link, and names the work a removal affects', async () => {
  const gone = linked
  answers['associations.unlink'] = () => {
    linked = []
    return ok({ status: 'removed', id: 'lnk_one' })
  }
  answers['resources.unlink'] = () => ok({ status: 'unlinked', id: 'a' })
  await openLinks()
  press('Remove the link to Checkout cutover')
  expect(sent('associations.unlink')).toEqual([])
  find('[data-control="link-confirm"]').click()
  await vi.waitFor(() => expect(find('#feedback').textContent).toBe('Link removed.'))
  expect(links()).toEqual([])
  expect(document.querySelector('[data-links]')).toBeNull()

  linked = gone
  press('Refresh')
  await vi.waitFor(() => expect(find('[data-links]').textContent).toContain('Checkout cutover'))
  await settled()
  press('Remove Guide')
  expect(find('.question').textContent).toContain('Checkout cutover')
  find('#resources [data-control="save"]').click()
  await vi.waitFor(() =>
    expect(sent('resources.unlink')).toMatchObject([{ confirmedAssociations: ['lnk_one'] }])
  )
})

it('shows a paired device the links without a way to change them', async () => {
  canEdit = false
  await openLinks()
  expect(links()[0]!.textContent).toContain('For Checkout cutover')
  expect(buttons('.linked')).toEqual(['Close'])
})

it('says how to link to Workstreams while that plugin does not answer', async () => {
  answers['associations.targets'] = () => ok({ places: [], workstreams: null })
  await openLinks()
  press('Link to work')
  await vi.waitFor(() =>
    expect(find('.linked').textContent).toContain('turn on the Workstreams plugin')
  )
})

it('names the work that deleting a collection unlinks, including one added meanwhile', async () => {
  const subject = { kind: 'collection', id: 'costs' }
  const costs = { id: 'costs', name: 'Costs', revision: 1, size: 0 }
  let associations = [place('one', 'Checkout cutover', subject)]
  answers['collections.list'] = () => ok({ items: [costs], workstreams: [], attention: 0 })
  answers['collections.read'] = () =>
    ok({
      collection: costs,
      items: [],
      placements: [],
      associations,
      inherited: [],
      starts: [],
      health: [],
      nextCursor: null
    })
  answers['collections.delete'] = ({ confirmedAssociations }) => {
    if (confirmedAssociations.length < 2) {
      associations = [...associations, place('two', 'Runner costs', subject)]
      return { ok: false, code: 'placements_changed', message: '', placements: [], associations }
    }
    return ok({ status: 'deleted', id: 'costs' })
  }
  await openPanel()
  const choice = find<HTMLSelectElement>('#collection')
  choice.value = 'costs'
  choice.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(find('#collection-work').textContent).toBe('Linked work (1)'))
  await settled()
  find('#delete-collection').click()
  expect(find('#collection-form').textContent).toContain('Checkout cutover')
  find('#collection-form .danger').click()
  await vi.waitFor(() => expect(find('#collection-form').textContent).toContain('Runner costs'))
  await vi.waitFor(() => expect(find<HTMLButtonElement>('#save').disabled).toBe(false))
  find('#collection-form .danger').click()
  await vi.waitFor(() =>
    expect(sent('collections.delete').map((input) => input.confirmedAssociations)).toEqual([
      ['lnk_one'],
      ['lnk_one', 'lnk_two']
    ])
  )
})
