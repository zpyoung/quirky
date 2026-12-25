import type { FileReferenceInspection } from '@quirky/plugin-sdk'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  APP,
  entryOf,
  nextOperation,
  PAGE,
  PAIRED,
  prepareResourceCommands
} from './fixtures/command-caller'
import { resourceEntrySchema, type ResourceSource } from './resource-entry'
import { recordSource } from './resource-target'
import { healthSchema } from './source-health'
import { ResourceStore } from './store/resource-store'
import { inTransaction, openResourcesDb } from './store/resources-db'

const { host, call, save, list } = prepareResourceCommands()

const MAIN = 'worktree:repo-app::/work/app'
const ISSUES = 'quirky.issues'
const PIPELINES = 'quirky.pipelines'
const WORKSTREAMS = 'quirky.workstreams'
const first = 'a'.repeat(64)
const later = 'b'.repeat(64)
const plan = { kind: 'workspace-path', workspaceKey: MAIN, path: 'docs/plan.md', item: 'file' }

const stateSchema = z.object({
  id: z.string(),
  health: healthSchema,
  checked: z.boolean(),
  repairs: z.array(z.string()),
  movedFrom: z.string().nullable(),
  movedTo: z.string().nullable(),
  entry: resourceEntrySchema.nullable()
})
const statesSchema = z.object({
  ok: z.literal(true),
  value: z.object({ states: z.array(stateSchema) })
})
const pageSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    states: z.array(stateSchema),
    nextCursor: z.string().nullable(),
    total: z.number()
  })
})
const bindingsSchema = z.object({
  value: z.object({
    current: z.object({ revision: z.number(), sourceRevision: z.string().nullable() }),
    replaced: z.array(
      z.object({
        revision: z.number(),
        cause: z.string(),
        sourceRevision: z.string().nullable(),
        source: z.record(z.string(), z.unknown())
      })
    )
  })
})

function answer(...results: FileReferenceInspection[]) {
  host.files.inspect.mockResolvedValueOnce({ results })
}
async function saveFile(target: object = plan) {
  answer({ state: 'available', item: 'file', seen: 'c2Vlbg', revision: first })
  const input = { projectKey: APP, operationId: nextOperation(), target }
  return entryOf(await call('resources.save', input)).entry
}
async function check(id: string, more: object = {}) {
  const reply = await call('resources.check', { projectKey: APP, ids: [id], ...more })
  return statesSchema.parse(reply).value.states[0]!
}
const relink = (id: string, expectedRevision: number, target: object, confirmed: object = {}) =>
  call('resources.relink', {
    projectKey: APP,
    operationId: nextOperation(),
    id,
    expectedRevision,
    target,
    ...confirmed
  })
const bindingsOf = async (id: string) =>
  bindingsSchema.parse(await call('resources.bindings', { projectKey: APP, id })).value
const entryNow = async (id: string) => (await list(APP, { only: id })).items[0]!

function seed(...sources: ResourceSource[]): string[] {
  const db = openResourcesDb(host.directory)
  try {
    return inTransaction(db, () => {
      let at = 1790000000000
      const store = new ResourceStore({ db, projectKey: APP, now: () => (at += 1) })
      return sources.map(
        (source) =>
          store.save({ source, label: null, provenance: { savedFrom: 'desktop' } }).subjectId
      )
    })
  } finally {
    db.close()
  }
}
const record = (pluginKey: string, recordType: string, recordId: string, revision = '3') =>
  recordSource({ name: recordId, pluginKey, recordType, recordId, recordRevision: revision })

/** The plugins that hold the records. Each answer is made when it is asked for. */
type Answer = Record<string, unknown>
type Providers = Partial<Record<string, (id: string) => Answer | Promise<Answer>>>
function answerRecords(providers: Providers) {
  host.requests.send.mockImplementation(async ({ pluginKey, input }) => {
    const provider = providers[pluginKey]
    if (!provider) {
      return { available: false, reason: 'not_enabled' }
    }
    const { id } = z.object({ id: z.string().default('') }).parse(input)
    return { available: true, result: await provider(id) }
  })
}
const found = (revision: string, more: object = {}) => ({
  state: 'found',
  title: 'Use SQLite',
  revision,
  ...more
})

it('follows a rename the host recognized, and keeps what the resource pointed to before', async () => {
  const { id } = await saveFile()
  answer({
    state: 'missing',
    moved: {
      workspaceId: MAIN,
      path: 'archive/plan.md',
      state: 'available',
      seen: 'bmV3',
      revision: first
    }
  })
  const state = await check(id)
  expect(host.files.inspect).toHaveBeenLastCalledWith({
    projectKey: APP,
    references: [
      {
        place: { kind: 'workspace', workspaceId: MAIN, path: 'docs/plan.md' },
        item: 'file',
        known: 'c2Vlbg'
      }
    ]
  })
  expect(state).toMatchObject({
    health: { state: 'current', reason: 'followed', observedRevision: first },
    checked: true,
    movedFrom: 'docs/plan.md',
    entry: { id, revision: 2, binding: { revision: 2, sourceRevision: first } }
  })
  expect((await entryNow(id)).source).toMatchObject({ path: 'archive/plan.md', workspaceKey: MAIN })
  expect((await bindingsOf(id)).replaced).toMatchObject([
    { revision: 1, cause: 'followed', sourceRevision: first, source: { path: 'docs/plan.md' } }
  ])

  // It was edited as well, so the revision it was saved with stays the one to compare with.
  answer({
    state: 'missing',
    moved: {
      workspaceId: MAIN,
      path: 'done.md',
      state: 'changed',
      reason: 'edited',
      seen: 'bGF0ZXI',
      revision: later
    }
  })
  expect(await check(id)).toMatchObject({
    health: { state: 'changed', reason: 'edited', observedRevision: later },
    repairs: ['accept'],
    entry: { binding: { revision: 3, sourceRevision: first } }
  })
  answer({ state: 'changed', reason: 'edited', item: 'file', seen: 'bGF0ZXI', revision: later })
  await check(id)
  expect(host.files.inspect.mock.lastCall?.[0].references[0]?.known).toBe('bmV3')
})

it('does not follow a rename onto a place that is saved already', async () => {
  const { id } = await saveFile()
  await saveFile({ ...plan, path: 'archive/plan.md' })
  answer({
    state: 'missing',
    moved: { workspaceId: MAIN, path: 'archive/plan.md', state: 'available', seen: 'bmV3' }
  })
  expect(await check(id)).toMatchObject({
    health: { state: 'missing', reason: 'moved' },
    movedTo: 'archive/plan.md',
    movedFrom: null
  })
  expect(await entryNow(id)).toMatchObject({ revision: 1, source: { path: 'docs/plan.md' } })
})

it('takes a new file at the old path only after the user saw it and what it affects', async () => {
  const { id } = await saveFile()
  const created = await call('collections.create', {
    projectKey: APP,
    operationId: nextOperation(),
    name: 'Costs'
  })
  const { collection } = z
    .object({ value: z.object({ collection: z.object({ id: z.string() }) }) })
    .parse(created).value
  await call('collections.add', {
    projectKey: APP,
    operationId: nextOperation(),
    id: collection.id,
    expectedRevision: 1,
    members: [{ resourceId: id, purpose: 'Baseline' }]
  })
  const replaced: FileReferenceInspection = {
    state: 'changed',
    reason: 'replaced',
    item: 'file',
    seen: 'b3RoZXI',
    revision: later,
    moved: {
      workspaceId: MAIN,
      path: 'archive/plan.md',
      state: 'available',
      seen: 'bmV3',
      revision: first
    }
  }
  answer(replaced)
  expect(await check(id)).toMatchObject({
    health: { state: 'changed', reason: 'replaced', observedRevision: later },
    repairs: ['follow', 'accept', 'choose'],
    movedTo: 'archive/plan.md',
    entry: null
  })
  expect((await entryNow(id)).binding).toMatchObject({ revision: 1, sourceRevision: first })

  answer(replaced)
  const asked = await relink(id, 1, { kind: 'current', observed: later })
  expect(asked).toMatchObject({
    code: 'placements_changed',
    placements: [{ collectionName: 'Costs' }]
  })
  const { placements } = z
    .object({ placements: z.array(z.object({ membershipId: z.string() })) })
    .parse(asked)
  const confirmed = { confirmedMemberships: placements.map(({ membershipId }) => membershipId) }

  // The file changed again after the question was shown.
  answer({ ...replaced, revision: 'c'.repeat(64) })
  expect(await relink(id, 1, { kind: 'current', observed: later }, confirmed)).toMatchObject({
    code: 'source_changed'
  })
  answer(replaced)
  expect(await relink(id, 1, { kind: 'moved', path: 'elsewhere.md' }, confirmed)).toMatchObject({
    code: 'source_changed'
  })
  expect((await bindingsOf(id)).replaced).toEqual([])

  answer(replaced)
  expect(
    entryOf(await relink(id, 1, { kind: 'moved', path: 'archive/plan.md' }, confirmed)).entry
  ).toMatchObject({
    id,
    source: { path: 'archive/plan.md' },
    binding: { revision: 2, sourceRevision: first }
  })
  answer({ ...replaced, reason: 'edited', moved: undefined })
  expect(
    entryOf(await relink(id, 2, { kind: 'current', observed: later }, confirmed)).entry.binding
  ).toMatchObject({ revision: 3, sourceRevision: later })
  expect((await bindingsOf(id)).replaced).toMatchObject([
    { revision: 2, cause: 'accepted', sourceRevision: first },
    { revision: 1, cause: 'relinked', sourceRevision: first, source: { path: 'docs/plan.md' } }
  ])
})

it.each<[string, FileReferenceInspection, object]>([
  ['moved out of the project', { state: 'missing' }, { state: 'missing', reason: null }],
  [
    'behind a link that leaves it',
    { state: 'changed', reason: 'outside' },
    { state: 'inaccessible', reason: 'outside' }
  ],
  [
    'in a deleted checkout',
    { state: 'missing', reason: 'workspace' },
    { state: 'missing', reason: 'workspace' }
  ],
  [
    'on another branch',
    { state: 'missing', reason: 'branch' },
    { state: 'missing', reason: 'branch' }
  ],
  [
    'saved again or replaced',
    { state: 'changed', reason: 'rewritten', item: 'file', seen: 'bmV3', revision: later },
    { state: 'changed', reason: 'rewritten', observedRevision: later }
  ],
  [
    'in two checkouts',
    { state: 'ambiguous', workspaces: [{ workspaceId: MAIN, name: 'app' }] },
    { state: 'ambiguous' }
  ],
  [
    'on a computer that is not connected',
    { state: 'unsupported', reason: 'remote' },
    { state: 'inaccessible', reason: 'remote' }
  ],
  [
    'one whose lines may hold secrets',
    { state: 'unsupported', reason: 'secret' },
    { state: 'unknown', reason: 'secret', observedRevision: null }
  ],
  ['on an ejected disk', { state: 'offline' }, { state: 'offline' }]
])('reports a file that is %s without changing where it points', async (_name, now, health) => {
  const entry = await saveFile()
  // The last answer is also given for the other checkouts, where nothing has it.
  host.files.inspect.mockResolvedValue({ results: [now] })
  expect((await check(entry.id)).health).toMatchObject(health)
  expect(await entryNow(entry.id)).toEqual(entry)

  host.files.inspect.mockResolvedValue({
    results: [{ state: 'available', item: 'file', seen: 'c2Vlbg', revision: first }]
  })
  expect((await check(entry.id)).health).toMatchObject({ state: 'current', coverage: 'revision' })
  expect((await bindingsOf(entry.id)).replaced).toEqual([])
})

it('names what replaced a decision, and moves on only when the user does', async () => {
  const [id] = seed(record(ISSUES, 'decision', 'QRK-D1'))
  answerRecords({
    [ISSUES]: (recordId) =>
      recordId === 'QRK-D1'
        ? found('4', { supersededBy: { id: 'QRK-D2', title: 'QRK-D2 · Use Postgres' } })
        : found('1', { title: 'QRK-D2 · Use Postgres' })
  })
  expect(await check(id!)).toMatchObject({
    health: {
      state: 'superseded',
      observedRevision: '4',
      successor: { id: 'QRK-D2', name: 'QRK-D2 · Use Postgres' }
    },
    repairs: ['successor']
  })
  expect((await entryNow(id!)).source).toMatchObject({ recordId: 'QRK-D1', recordRevision: '3' })
  expect(await relink(id!, 1, { kind: 'successor', id: 'QRK-D3' })).toMatchObject({
    code: 'source_changed'
  })
  expect(entryOf(await relink(id!, 1, { kind: 'successor', id: 'QRK-D2' })).entry).toMatchObject({
    id,
    source: { recordId: 'QRK-D2', name: 'QRK-D2 · Use Postgres' },
    binding: { revision: 2, sourceRevision: '1' }
  })
  expect((await bindingsOf(id!)).replaced).toMatchObject([
    { revision: 1, sourceRevision: '3', source: { recordId: 'QRK-D1', recordRevision: '3' } }
  ])
})

it('says nothing about a record its plugin no longer shares, and finds it again later', async () => {
  const [id] = seed(record(ISSUES, 'issue', 'QRK-1'))
  host.requests.send.mockRejectedValue(new Error('scope_denied'))
  expect((await check(id!)).health).toMatchObject({
    state: 'inaccessible',
    reason: 'provider_off',
    observedRevision: null,
    successor: null
  })
  answerRecords({ [ISSUES]: () => found('3') })
  expect((await check(id!)).health).toMatchObject({ state: 'current', coverage: 'revision' })
})

it('lets one of two people relink, and keeps what the other one had seen', async () => {
  const { id } = await saveFile()
  host.files.inspect.mockResolvedValue({
    results: [{ state: 'available', item: 'file', seen: 'bmV3', revision: later }]
  })
  const paths = ['one.md', 'two.md']
  const replies = await Promise.all(paths.map((path) => relink(id, 1, { ...plan, path })))
  const won = replies.findIndex(({ ok }) => ok)
  const entry = await entryNow(id)
  expect(entry).toMatchObject({ revision: 2, source: { path: paths[won] } })
  expect(replies[1 - won]).toMatchObject({ code: 'revision_conflict', current: entry })
  expect((await bindingsOf(id)).replaced).toMatchObject([{ revision: 1, sourceRevision: first }])
})

const refresh = async (cursor: string | null) =>
  pageSchema.parse(
    await call('resources.refresh', { projectKey: APP, ...(cursor ? { cursor } : {}) })
  ).value
async function refreshAll() {
  const pages = []
  let cursor: string | null = null
  do {
    const page: z.infer<typeof pageSchema>['value'] = await refresh(cursor)
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

it('refreshes 500 resources with few open reads, and counts what a failing provider hid', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1790000100000 })
  const ids = seed(
    ...Array.from({ length: 500 }, (_, index): ResourceSource => {
      if (index % 5 === 4) {
        const url = `${PAGE}/${index}`
        return { kind: 'link', identity: url, name: url, url }
      }
      return index % 5 === 3
        ? record(PIPELINES, 'run', `run-${index}`)
        : record(ISSUES, 'issue', `QRK-${index}`)
    })
  )
  const open = { [ISSUES]: 0, [PIPELINES]: 0 }
  const most = { ...open }
  const asked = { ...open }
  const reading = async (key: typeof ISSUES | typeof PIPELINES, reply: () => Answer) => {
    asked[key] += 1
    open[key] += 1
    most[key] = Math.max(most[key], open[key])
    await new Promise((resolve) => setImmediate(resolve))
    open[key] -= 1
    return reply()
  }
  const failing = () => {
    throw new Error('worker crashed')
  }
  answerRecords({
    [ISSUES]: (id) => reading(ISSUES, () => found(id.endsWith('0') ? '4' : '3')),
    [PIPELINES]: () => reading(PIPELINES, failing)
  })

  const pages = await refreshAll()
  expect(pages.map(({ total }) => total)).toEqual(Array(10).fill(500))
  const states = pages.flatMap((page) => page.states)
  expect(new Set(states.map(({ id }) => id))).toEqual(new Set(ids))
  const count = (state: string) => states.filter(({ health }) => health.state === state).length
  // 300 issues, of which 50 changed, then 100 runs nobody could read and 100 links.
  expect([count('current'), count('changed'), count('unknown')]).toEqual([250, 50, 200])
  expect(states.filter(({ checked }) => !checked)).toHaveLength(200)
  expect(most[ISSUES]).toBeLessThanOrEqual(2)
  expect(most[PIPELINES]).toBeLessThanOrEqual(2)
  expect(asked[ISSUES]).toBe(300)
  // The first page finds out that it fails. The other nine leave it alone.
  expect(asked[PIPELINES]).toBeLessThanOrEqual(3)
  expect(await call('collections.list', { projectKey: APP })).toMatchObject({
    value: { attention: 50 }
  })
  expect((await list(APP, { attention: true, limit: 100 })).items).toHaveLength(50)

  const before = asked[PIPELINES]
  answerRecords({
    [ISSUES]: () => found('3'),
    [PIPELINES]: () => reading(PIPELINES, () => found('3'))
  })
  await refresh(null)
  expect(asked[PIPELINES]).toBe(before)
  vi.setSystemTime(1790000100000 + 31_000)
  const recovered = (await refreshAll()).flatMap(({ states: again }) => again)
  expect(recovered.filter(({ health }) => health.state === 'current')).toHaveLength(400)
})

it('asks a provider that just failed again when the user retries one resource', async () => {
  const [one, two, never] = seed(
    ...['QRK-1', 'QRK-2', 'QRK-3'].map((id) => record(ISSUES, 'issue', id))
  )
  answerRecords({ [ISSUES]: () => found('3') })
  expect(await check(two!)).toMatchObject({ health: { state: 'current' }, checked: true })
  host.requests.send.mockRejectedValue(new Error('worker crashed'))
  await check(one!)
  answerRecords({ [ISSUES]: () => found('3') })
  expect(await check(never!)).toMatchObject({
    health: { state: 'unknown', reason: 'not_asked' },
    checked: false,
    repairs: ['retry']
  })
  // What an earlier check found is still shown, but it doesn't count as checked now.
  expect(await check(two!)).toMatchObject({
    health: { state: 'current' },
    checked: false,
    repairs: ['retry']
  })
  expect(await check(two!, { retry: true })).toMatchObject({ health: { state: 'current' } })
  expect(await check(one!)).toMatchObject({ health: { state: 'current' } })
})

it('stops reading once the project is no longer shared, and stores nothing', async () => {
  const ids = seed(
    ...Array.from({ length: 50 }, (_, index) => record(ISSUES, 'issue', `QRK-${index}`))
  )
  answerRecords({
    [ISSUES]: () => {
      host.approved.splice(0)
      throw new Error('scope_denied')
    }
  })
  await expect(call('resources.refresh', { projectKey: APP })).rejects.toThrow(/^scope_denied$/)
  expect(host.requests.send.mock.calls.length).toBeLessThanOrEqual(2)
  host.approved = [APP]
  expect(await call('resources.list', { projectKey: APP })).toMatchObject({
    value: { health: expect.arrayContaining([{ ...unasked, id: ids[0] }]) }
  })
})
const unasked = {
  state: 'unknown',
  reason: 'not_asked',
  coverage: 'none',
  observedRevision: null,
  successor: null,
  checkedAt: null
}

it('tells a linked Workstream about a change once, and again after it could not be told', async () => {
  const [id] = seed(record(ISSUES, 'decision', 'QRK-D1'))
  let isOn = true
  const told: unknown[] = []
  host.requests.send.mockImplementation(async ({ pluginKey, name, input }) => {
    if (pluginKey === ISSUES) {
      return { available: true, result: found('4') }
    }
    if (name === 'workstreams.list') {
      const items = [{ hostId: 'local', id: 'ws_one', name: 'Checkout cutover', status: 'active' }]
      return { available: true, result: { items, nextCursor: null } }
    }
    if (!isOn) {
      return { available: false, reason: 'not_enabled' }
    }
    told.push(input)
    return { available: true, result: { recorded: 1 } }
  })
  await call('associations.link', {
    projectKey: APP,
    operationId: nextOperation(),
    subject: { kind: 'resource', id },
    target: { kind: 'workstream', id: 'ws_one' },
    purpose: 'Baseline',
    note: null
  })
  isOn = false
  await check(id!)
  expect(told).toEqual([])
  isOn = true
  await check(id!)
  await check(id!)
  expect(told).toEqual([
    {
      noticeId: '1/changed/edited/4',
      workstreamIds: ['ws_one'],
      resource: { id, name: 'QRK-D1' },
      change: 'changed',
      reason: 'edited',
      bindingRevision: 1,
      sourceRevision: '3',
      observedRevision: '4'
    }
  ])
  expect(host.requests.send.mock.calls.map(([{ pluginKey }]) => pluginKey)).toContain(WORKSTREAMS)

  await relink(id!, 1, { kind: 'current', observed: '4' }, await usesOf(id!))
  await check(id!)
  expect(told).toHaveLength(2)
  expect(told[1]).toMatchObject({ change: 'relinked', bindingRevision: 2, sourceRevision: '4' })
})

it('tells a Workstream once that a file moved, also when only its collection is linked', async () => {
  const told: unknown[] = []
  host.requests.send.mockImplementation(async ({ name, input }) => {
    if (name === 'workstreams.list') {
      const items = [{ hostId: 'local', id: 'ws_one', name: 'Checkout cutover', status: 'active' }]
      return { available: true, result: { items, nextCursor: null } }
    }
    told.push(input)
    return { available: true, result: { recorded: 1 } }
  })
  const { id } = await saveFile()
  const write = { projectKey: APP, operationId: nextOperation() }
  const { collection } = z
    .object({ value: z.object({ collection: z.object({ id: z.string() }) }) })
    .parse(await call('collections.create', { ...write, name: 'Costs' })).value
  await call('collections.add', {
    ...write,
    operationId: nextOperation(),
    id: collection.id,
    expectedRevision: 1,
    members: [{ resourceId: id, purpose: 'Baseline' }]
  })
  await call('associations.link', {
    ...write,
    operationId: nextOperation(),
    subject: { kind: 'collection', id: collection.id },
    target: { kind: 'workstream', id: 'ws_one' },
    purpose: 'Baseline',
    note: null
  })
  expect(await call('resources.list', { projectKey: APP })).toMatchObject({
    value: {
      associations: [],
      inherited: [{ resourceId: id, kind: 'workstream', name: 'Checkout cutover' }]
    }
  })
  const moved = {
    path: 'archive/plan.md',
    state: 'available',
    seen: 'bmV3',
    revision: first
  } as const
  answer({ state: 'missing', moved: { workspaceId: MAIN, ...moved } })
  expect((await check(id)).health).toMatchObject({ state: 'current', reason: 'followed' })
  answer({ state: 'available', item: 'file', seen: 'bmV3', revision: first })
  expect((await check(id)).health).toMatchObject({ state: 'current', reason: null })
  expect(told).toMatchObject([
    { workstreamIds: ['ws_one'], change: 'relinked', reason: 'followed', bindingRevision: 2 }
  ])
})
async function usesOf(id: string) {
  const { value } = z
    .object({ value: z.object({ associations: z.array(z.object({ id: z.string() })) }) })
    .parse(await call('resources.list', { projectKey: APP, only: id }))
  return { confirmedAssociations: value.associations.map((link) => link.id) }
}

it('lets a paired device check without changing where anything points', async () => {
  const entry = await saveFile()
  await save(APP, PAGE)
  answer({
    state: 'missing',
    moved: { workspaceId: MAIN, path: 'archive/plan.md', state: 'available', seen: 'bmV3' }
  })
  const reply = await call('resources.refresh', { projectKey: APP }, PAIRED)
  expect(reply).toMatchObject({
    value: {
      total: 2,
      states: expect.arrayContaining([
        expect.objectContaining({ state: 'unknown', reason: 'not_checkable', checked: false }),
        expect.objectContaining({ id: entry.id, state: 'missing', reason: null, checked: true })
      ])
    }
  })
  expect(JSON.stringify(reply)).not.toMatch(/archive|work\/app|bmV3/)
  expect(await entryNow(entry.id)).toEqual(entry)
  expect(await call('resources.list', { projectKey: APP, only: entry.id }, PAIRED)).toMatchObject({
    value: { health: [{ id: entry.id, state: 'unknown', checkedAt: null }] }
  })
})
