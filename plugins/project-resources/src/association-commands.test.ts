import type { Invocation } from '@quirky/plugin-sdk'
import { beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { associationSchema, linkedPlaceSchema } from './association'
import { associationProvider } from './association-provider'
import { collectionSchema } from './collection'
import {
  APP,
  DESKTOP,
  nextOperation,
  NOTES,
  PAGE,
  PAIRED,
  prepareResourceCommands,
  TWIN
} from './fixtures/command-caller'

const { host, context, call, save, list } = prepareResourceCommands()

const WORKTREE = 'worktree:repo-app::/work/app'
const okSchema = z.object({ ok: z.literal(true), value: z.unknown() })
const linkSchema = z.object({ status: z.string(), association: associationSchema })
const listSchema = z.object({
  items: z.array(z.object({ association: associationSchema, state: z.string() })),
  total: z.number(),
  nextCursor: z.string().nullable()
})
const usesSchema = z.object({
  items: z.array(
    z.object({ route: z.string(), kind: z.string(), id: z.string(), name: z.string() })
  ),
  total: z.number()
})
const searchSchema = z.object({
  items: z.array(z.object({ id: z.string(), route: z.string(), uses: z.array(z.unknown()) })),
  total: z.number()
})

/** What Workstreams holds. Null means that it is off or not shared with the project. */
let workstreams: { id: string; name: string; status: string }[] | null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1790000000000 })
  workstreams = [
    { id: 'ws_one', name: 'Checkout cutover', status: 'active' },
    { id: 'ws_two', name: 'Runner costs', status: 'stopped' }
  ]
  host.requests.verify.mockReset().mockResolvedValue(true)
  host.requests.send.mockImplementation(async ({ name, input }) => {
    if (!workstreams) {
      return { available: false, reason: 'not_enabled' }
    }
    const { ids } = z.object({ ids: z.array(z.string()).optional() }).parse(input)
    const items = workstreams.map((one) => ({ hostId: 'local', ...one }))
    expect(name).toBe('workstreams.list')
    return {
      available: true,
      result: {
        items: ids ? items.filter(({ id }) => ids.includes(id)) : items,
        nextCursor: null
      }
    }
  })
})

const succeed = async (reply: Promise<unknown>) => okSchema.parse(await reply).value
const change = (command: string, input: object, projectKey = APP) =>
  call(command, { projectKey, operationId: nextOperation(), ...input })
const resource = (id: string) => ({ kind: 'resource', id })
const workstream = (id: string) => ({ kind: 'workstream', id })
async function link(subject: object, target: object, purpose: string, note: string | null = null) {
  // Links are listed oldest first, and two of one millisecond have no order.
  vi.setSystemTime(Date.now() + 1)
  const reply = change('associations.link', { subject, target, purpose, note })
  return linkSchema.parse(await succeed(reply))
}
const linksOf = async (subject: object, caller?: Invocation) =>
  listSchema.parse(await succeed(call('associations.list', { projectKey: APP, subject }, caller)))
const usesOf = async (id: string, caller?: Invocation) =>
  usesSchema.parse(await succeed(call('resources.backlinks', { projectKey: APP, id }, caller)))
const search = async (query: string, association?: object, caller?: Invocation) =>
  searchSchema.parse(await succeed(call('resources.search', { query, association }, caller)))

it('says something different about one resource for each Workstream that uses it', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const first = await link(resource(entry.id), workstream('ws_one'), 'Rollback plan', 'Step four')
  const second = await link(resource(entry.id), workstream('ws_two'), 'July baseline')
  expect(first.association).toMatchObject({
    version: 1,
    subject: { hostId: 'local', namespace: 'quirky.project-resources', projectKey: APP },
    target: { hostId: 'local', namespace: 'quirky.workstreams', projectKey: APP, id: 'ws_one' },
    revision: 1
  })
  expect(await usesOf(entry.id)).toMatchObject({
    items: [
      { kind: 'workstream', id: 'ws_one', name: 'Checkout cutover' },
      { kind: 'workstream', id: 'ws_two', name: 'Runner costs' }
    ],
    total: 2
  })

  expect((await search('guide', workstream('ws_one'))).total).toBe(1)
  expect((await search('step four', workstream('ws_one'))).total).toBe(1)
  expect((await search('step four', workstream('ws_two'))).total).toBe(0)
  expect((await search('checkout')).items).toMatchObject([{ id: entry.id }])
  expect((await search('guide', workstream('ws_other'))).total).toBe(0)

  await succeed(change('associations.unlink', { id: first.association.id, expectedRevision: 1 }))
  expect((await linksOf(resource(entry.id))).items).toEqual([
    { association: second.association, state: 'stopped' }
  ])
  expect((await search('guide', workstream('ws_one'))).total).toBe(0)
  expect((await search('baseline', workstream('ws_two'))).total).toBe(1)
  expect((await list(APP)).items).toEqual([entry])
})

it('links once however often it is asked, and refuses an old revision', async () => {
  const { entry } = await save(APP, PAGE)
  const input = {
    projectKey: APP,
    operationId: nextOperation(),
    subject: resource(entry.id),
    target: workstream('ws_one'),
    purpose: 'Rollback plan',
    note: null
  }
  const first = await call('associations.link', input)
  // A retry answers the same even after the Workstream closed.
  workstreams = [{ id: 'ws_one', name: 'Checkout cutover', status: 'archived' }]
  expect(await call('associations.link', input)).toEqual(first)
  expect(await call('associations.link', { ...input, purpose: 'Other' })).toMatchObject({
    code: 'operation_reused'
  })
  workstreams = [{ id: 'ws_one', name: 'Checkout cutover', status: 'active' }]
  const again = await link(resource(entry.id), workstream('ws_one'), 'Other')
  expect(again).toMatchObject({ status: 'exists', association: { purpose: 'Rollback plan' } })

  const { id } = again.association
  const edit = { id, expectedRevision: 1, purpose: 'Read first', note: 'Then call' }
  await succeed(change('associations.update', edit))
  const current = { id, purpose: 'Read first', note: 'Then call', revision: 2 }
  const conflict = { ok: false, code: 'revision_conflict', current }
  expect(await change('associations.update', edit)).toMatchObject(conflict)
  expect(await change('associations.unlink', { id, expectedRevision: 1 })).toMatchObject(conflict)
  await succeed(change('associations.unlink', { id, expectedRevision: 2 }))
  expect(await change('associations.unlink', { id, expectedRevision: 2 })).toMatchObject({
    code: 'not_found'
  })
})

it('never links or names anything outside its own project', async () => {
  const mine = (await save(APP, PAGE)).entry
  const theirs = (await save(TWIN, PAGE, 'Unannounced')).entry
  const attempt = (subject: object, target: object, projectKey = APP) =>
    change('associations.link', { subject, target, purpose: 'Why', note: null }, projectKey)
  expect(await attempt(resource(theirs.id), workstream('ws_one'))).toMatchObject({
    code: 'not_found'
  })
  for (const kind of ['project', 'folder']) {
    const other = await attempt(resource(mine.id), { kind, id: TWIN })
    expect(other).toMatchObject({ code: 'other_project' })
    expect(await attempt(resource(mine.id), { kind, id: 'project:unknown' })).toEqual(other)
  }
  expect(
    await attempt(resource(mine.id), { kind: 'worktree', id: 'worktree:repo-twin::/work/twin' })
  ).toMatchObject({ code: 'unknown_workspace' })

  // The other project says what it needs in a record of its own.
  await succeed(attempt(resource(theirs.id), { kind: 'project', id: TWIN }, TWIN))
  await link(resource(mine.id), { kind: 'project', id: APP }, 'House style')
  const { items } = await usesOf(mine.id)
  expect(items).toMatchObject([{ kind: 'project', id: APP, name: 'App' }])
  const limited = { ...DESKTOP, projectKeys: [APP] }
  expect((await search('guide', { kind: 'project', id: TWIN }, limited)).total).toBe(0)
  expect((await search(items[0]!.route, undefined, limited)).items).toMatchObject([{ id: mine.id }])
  expect(
    (await search(items[0]!.route, undefined, { ...PAIRED, projectKeys: [NOTES] })).total
  ).toBe(0)
  await expect(
    call('associations.list', { projectKey: TWIN, subject: resource(theirs.id) }, limited)
  ).rejects.toThrow(/^scope_denied$/)
})

it('tells a deleted checkout and a closed Workstream from an owner that did not answer', async () => {
  const { entry } = await save(APP, PAGE)
  const subject = resource(entry.id)
  await link(subject, { kind: 'worktree', id: WORKTREE }, 'Tried here')
  await link(subject, workstream('ws_one'), 'Rollback plan')
  await link(subject, workstream('ws_two'), 'Baseline')
  const states = async () => (await linksOf(subject)).items.map(({ state }) => state)
  expect(await states()).toEqual(['active', 'active', 'stopped'])

  host.worktrees = []
  workstreams = [{ id: 'ws_one', name: 'Checkout cutover', status: 'archived' }]
  expect(await states()).toEqual(['missing', 'archived', 'missing'])
  expect((await linksOf(subject)).items.map(({ association }) => association.target.name)).toEqual([
    'app',
    'Checkout cutover',
    'Runner costs'
  ])
  const attempt = (target: object) =>
    change('associations.link', { subject, target, purpose: 'Why', note: null })
  expect(await attempt(workstream('ws_one'))).toMatchObject({ code: 'target_closed' })
  expect(await attempt(workstream('ws_two'))).toMatchObject({ code: 'target_missing' })

  workstreams = null
  expect(await states()).toEqual(['missing', 'unavailable', 'unavailable'])
  expect(await attempt(workstream('ws_one'))).toMatchObject({ code: 'target_unavailable' })
  expect(await succeed(call('associations.targets', { projectKey: APP }))).toEqual({
    places: [{ kind: 'project', id: APP, name: 'App' }],
    workstreams: null
  })
})

it('shows a paired device the links without a host path, until its grant is taken away', async () => {
  const { entry } = await save(APP, PAGE)
  const subject = resource(entry.id)
  const { association } = await link(subject, { kind: 'worktree', id: WORKTREE }, 'Tried here')
  const before = await linksOf(subject, PAIRED)
  expect(before.items).toMatchObject([
    { state: 'active', association: { target: { kind: 'worktree', name: 'app' } } }
  ])
  const seen = [
    before,
    await usesOf(entry.id, PAIRED),
    await call('resources.list', { projectKey: APP }, PAIRED),
    await call('resources.search', { query: 'tried here' }, PAIRED)
  ]
  expect(JSON.stringify(seen)).not.toContain('/work/app')
  expect((await usesOf(entry.id, PAIRED)).items).toMatchObject([{ id: association.id }])
  for (const [command, input] of [
    ['associations.link', { subject, target: workstream('ws_one'), purpose: 'a', note: null }],
    ['associations.unlink', { id: association.id, expectedRevision: 1 }],
    ['associations.targets', {}],
    ['associations.open', { id: association.id }]
  ] as const) {
    const operation = command.endsWith('link') ? { operationId: nextOperation() } : {}
    expect(await call(command, { projectKey: APP, ...operation, ...input }, PAIRED)).toMatchObject({
      code: 'read_only'
    })
  }

  host.approved = [NOTES]
  await expect(linksOf(subject, PAIRED)).rejects.toThrow(/^scope_denied$/)
  host.approved = [APP]
  expect(await linksOf(subject, PAIRED)).toEqual(before)
})

it('finds what is in a linked collection, and asks before a removal takes links with it', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const { collection } = z
    .object({ collection: collectionSchema })
    .parse(await succeed(change('collections.create', { name: 'Costs' })))
  await succeed(
    change('collections.add', {
      id: collection.id,
      expectedRevision: 1,
      members: [{ resourceId: entry.id, purpose: 'Baseline' }]
    })
  )
  const subject = { kind: 'collection', id: collection.id }
  const { association } = await link(subject, workstream('ws_one'), 'Everything on spending')
  expect((await search('spending', workstream('ws_one'))).items).toMatchObject([{ id: entry.id }])
  expect((await usesOf(entry.id)).items.map(({ name }) => name).toSorted()).toEqual([
    'Checkout cutover',
    'Costs'
  ])
  expect(await succeed(call('collections.list', { projectKey: APP }))).toMatchObject({
    workstreams: [{ id: 'ws_one', name: 'Checkout cutover' }]
  })

  const removal = { id: collection.id, expectedRevision: 2 }
  const refused = z
    .object({ code: z.literal('placements_changed'), associations: z.array(linkedPlaceSchema) })
    .parse(await change('collections.delete', removal))
  expect(refused.associations).toEqual([
    { id: association.id, subject, kind: 'workstream', name: 'Checkout cutover' }
  ])
  await succeed(
    change('collections.delete', { ...removal, confirmedAssociations: [association.id] })
  )
  expect((await search('guide', workstream('ws_one'))).total).toBe(0)

  const direct = await link(resource(entry.id), workstream('ws_one'), 'Rollback plan')
  const unlink = { id: entry.id, expectedRevision: 1 }
  expect(await change('resources.unlink', unlink)).toMatchObject({
    code: 'placements_changed',
    associations: [{ id: direct.association.id }]
  })
  await succeed(
    change('resources.unlink', {
      ...unlink,
      confirmedAssociations: [direct.association.id]
    })
  )
  expect((await list(APP)).items).toEqual([])
})

it('opens a linked Workstream through its host and nothing else', async () => {
  const { entry } = await save(APP, PAGE)
  const linked = await link(resource(entry.id), workstream('ws_one'), 'Rollback plan')
  const place = await link(resource(entry.id), { kind: 'project', id: APP }, 'House style')
  host.requests.send.mockResolvedValue({
    available: true,
    result: { state: 'found', title: 'Checkout cutover', revision: '3' }
  })
  const open = (id: string) => call('associations.open', { projectKey: APP, id })
  expect(await open(linked.association.id)).toMatchObject({ ok: true, value: { opened: true } })
  expect(host.captures.open).toHaveBeenCalledExactlyOnceWith({
    projectKey: APP,
    source: { kind: 'record', pluginKey: 'quirky.workstreams', type: 'workstream', id: 'ws_one' }
  })
  expect(await open(place.association.id)).toMatchObject({ code: 'invalid_argument' })
})

const CONSUMER: Invocation = {
  kind: 'plugin',
  subject: 'quirky.workstreams',
  authority: 'a'.repeat(64),
  projectKeys: [APP]
}
const ask = (route: string, input: object, caller = CONSUMER) =>
  associationProvider[`provide.${route}`]!(context(caller), input, () => {})
const target = { hostId: 'local', id: 'ws_one' }
const summariesSchema = z.object({
  items: z.array(
    z.looseObject({ id: z.string(), basis: z.string(), revision: z.number(), purpose: z.string() })
  ),
  total: z.number(),
  nextCursor: z.string().nullable()
})

it('lets Workstreams link and unlink for its own records only', async () => {
  const { entry } = await save(APP, PAGE, 'Guide')
  const hidden = (await save(TWIN, PAGE, 'Unannounced')).entry
  const request = {
    operationId: nextOperation(),
    subject: resource(entry.id),
    target: { ...target, name: 'Checkout cutover' },
    purpose: 'Rollback plan',
    note: null
  }
  expect(await succeed(ask('associations.candidates', { target }))).toMatchObject({
    items: [{ kind: 'resource', id: entry.id, name: 'Guide', sourceKind: 'link' }],
    total: 1
  })
  const first = await ask('associations.link', request)
  expect(await ask('associations.link', request)).toEqual(first)
  expect(await succeed(ask('associations.candidates', { target }))).toEqual({ items: [], total: 0 })
  expect(
    await ask('associations.link', {
      ...request,
      operationId: nextOperation(),
      subject: resource(hidden.id)
    })
  ).toEqual({ ok: false, code: 'not_found', message: expect.any(String) })
  const { items } = summariesSchema.parse(await succeed(ask('associations.list', { target })))
  expect(items).toMatchObject([{ basis: 'linked', purpose: 'Rollback plan', revision: 1 }])

  const { id } = items[0]!
  const unlink = { operationId: nextOperation(), id, expectedRevision: 1 }
  const another = { hostId: 'local', id: 'ws_two' }
  expect(await ask('associations.unlink', { ...unlink, target: another })).toMatchObject({
    code: 'not_found'
  })
  expect(await ask('associations.unlink', { ...unlink, target, expectedRevision: 2 })).toEqual({
    ok: false,
    code: 'revision_conflict',
    message: expect.any(String)
  })
  await succeed(ask('associations.unlink', { ...unlink, target }))
  expect(await linksOf(resource(entry.id))).toMatchObject({ total: 0 })
  expect((await list(APP)).items).toEqual([entry])
})

it('answers no plugin that the host does not vouch for', async () => {
  const { entry } = await save(APP, PAGE)
  await link(resource(entry.id), workstream('ws_one'), 'Rollback plan')
  const listing = (caller?: Invocation) => ask('associations.list', { target }, caller)
  for (const caller of [
    DESKTOP,
    { ...CONSUMER, authority: undefined },
    { ...CONSUMER, projectKeys: [APP, TWIN] },
    { ...CONSUMER, subject: 'lab.reader' }
  ]) {
    await expect(listing(caller)).rejects.toThrow(/^scope_denied$/)
  }
  host.requests.verify.mockResolvedValue(false)
  await expect(listing()).rejects.toThrow(/^scope_denied$/)
  host.requests.verify.mockResolvedValue(true)
  host.approved = [TWIN]
  await expect(listing()).rejects.toThrow(/^scope_denied$/)
})

it('pages summaries that always fit in one answer', async () => {
  const long = '語'
  for (let index = 0; index < 21; index += 1) {
    const { entry } = await save(APP, `${PAGE}/${index}`, long.repeat(200))
    await link(resource(entry.id), workstream('ws_one'), long.repeat(300), long.repeat(2000))
  }
  const first = await ask('associations.list', { target })
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(65536)
  const page = summariesSchema.parse(await succeed(Promise.resolve(first)))
  const rest = summariesSchema.parse(
    await succeed(ask('associations.list', { target, cursor: page.nextCursor }))
  )
  const seen = [...page.items, ...rest.items].map(({ id }) => id)
  expect([new Set(seen).size, page.total, rest.nextCursor]).toEqual([21, 21, null])
})
