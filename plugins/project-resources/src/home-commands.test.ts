import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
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
import { homeSidebar } from './home-commands'
import { homeLayoutSchema, homeNoteSchema, shelfSchema } from './project-home'

const { host, context, call, save, list } = prepareResourceCommands()

const NOW = 1790000000000
const homeSchema = z.object({
  ok: z.literal(true),
  value: z.object({
    note: homeNoteSchema,
    layout: homeLayoutSchema,
    order: z.object({ revision: z.number() }),
    pins: z.object({
      items: z.array(z.object({ entry: z.object({ id: z.string() }), shelf: shelfSchema })),
      total: z.number(),
      nextCursor: z.string().nullable()
    })
  })
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

const home = async (projectKey = APP, input: object = {}) =>
  homeSchema.parse(await call('home.read', { projectKey, ...input })).value
const pinsOf = async (projectKey = APP) =>
  (await home(projectKey)).pins.items.map(({ entry }) => entry.id)
const change = (command: string, input: object, projectKey = APP) =>
  call(command, { projectKey, operationId: nextOperation(), ...input })

async function pinned(projectKey: string, name: string) {
  const { entry } = await save(projectKey, `${PAGE}/${name}`, name)
  const pin = { id: entry.id, expectedRevision: entry.revision, pinned: true }
  expect(await change('resources.pin', pin, projectKey)).toMatchObject({ ok: true })
  return entry.id
}

it('keeps the pins, their order and the note of each scope apart', async () => {
  const [one, two, three] = [
    await pinned(APP, 'one'),
    await pinned(APP, 'two'),
    await pinned(APP, 'three')
  ]
  const twin = await pinned(TWIN, 'one')
  const notes = await pinned(NOTES, 'one')
  const { order } = await home()
  const first = { id: three, expectedRevision: order.revision, after: null, shelf: 'dashboards' }
  expect(await change('home.arrange', first)).toMatchObject({ ok: true })
  const note = {
    expectedRevision: 1,
    lastOutcome: 'Cutover done',
    nextStep: 'Watch the error rate'
  }
  expect(await change('home.note', note)).toMatchObject({ ok: true })
  const layout = { compact: true, collapsed: ['runs'] }
  expect(await change('home.layout', { layout })).toMatchObject({ ok: true })

  // The only checkout of the project goes away.
  host.worktrees = []
  expect(await home()).toMatchObject({
    note: { lastOutcome: 'Cutover done', nextStep: 'Watch the error rate', editedAt: NOW },
    layout,
    pins: {
      items: [
        { entry: { id: three }, shelf: 'dashboards' },
        { entry: { id: one }, shelf: 'pins' },
        { entry: { id: two }, shelf: 'pins' }
      ],
      total: 3
    }
  })
  const quiet = { ...layout, updates: 'off' }
  expect(await change('home.layout', { layout: quiet })).toMatchObject({ ok: true })
  expect((await home()).layout).toEqual(quiet)
  for (const [key, id] of [
    [TWIN, twin],
    [NOTES, notes]
  ]) {
    expect(await pinsOf(key)).toEqual([id])
    expect((await home(key)).note).toMatchObject({ lastOutcome: null, nextStep: null })
    expect((await home(key)).layout.compact).toBe(false)
  }
  expect(await change('home.arrange', { ...first, id: twin, expectedRevision: 5 })).toMatchObject({
    ok: false
  })
  expect(await pinsOf(TWIN)).toEqual([twin])
})

it('refuses an order or a note that someone else changed first', async () => {
  const [one, two] = [await pinned(APP, 'one'), await pinned(APP, 'two')]
  const { order } = await home()
  const move = { id: two, expectedRevision: order.revision, after: null }
  expect(await change('home.arrange', move)).toMatchObject({ ok: true })
  expect(await change('home.arrange', move)).toMatchObject({
    code: 'revision_conflict',
    current: { revision: order.revision + 1 }
  })
  expect(await pinsOf()).toEqual([two, one])

  const note = { expectedRevision: 1, lastOutcome: null, nextStep: 'Mine' }
  expect(await change('home.note', note)).toMatchObject({ ok: true })
  expect(await change('home.note', { ...note, nextStep: 'Yours' })).toMatchObject({
    code: 'revision_conflict',
    current: { nextStep: 'Mine', revision: 2 }
  })
  const secret = { ...note, expectedRevision: 2, nextStep: `Use ghp_${'a1B2'.repeat(9)}` }
  expect(await change('home.note', secret)).toMatchObject({ code: 'credentials_refused' })
  expect((await home()).note.nextStep).toBe('Mine')
})

it('drops an unpinned or removed resource and pins it last again', async () => {
  const [one, two] = [await pinned(APP, 'one'), await pinned(APP, 'two')]
  await change('resources.pin', { id: one, expectedRevision: 2, pinned: false })
  expect(await pinsOf()).toEqual([two])
  await change('resources.pin', { id: one, expectedRevision: 3, pinned: true })
  expect(await pinsOf()).toEqual([two, one])
  await change('resources.unlink', { id: two, expectedRevision: 2 })
  expect(await pinsOf()).toEqual([one])
  expect((await list(APP)).items.map(({ id }) => id)).toEqual([one])
})

it('pages the pins, and starts over when their order changed in between', async () => {
  const ids = [await pinned(APP, 'one'), await pinned(APP, 'two'), await pinned(APP, 'three')]
  const { pins, order } = await home(APP, { limit: 2 })
  expect(pins.items.map(({ entry }) => entry.id)).toEqual(ids.slice(0, 2))
  expect(pins.total).toBe(3)
  const next = { limit: 2, cursor: pins.nextCursor }
  expect((await home(APP, next)).pins).toMatchObject({
    items: [{ entry: { id: ids[2] } }],
    nextCursor: null
  })
  await change('home.arrange', { id: ids[2], expectedRevision: order.revision, after: null })
  expect(await call('home.read', { projectKey: APP, ...next })).toMatchObject({
    code: 'invalid_cursor'
  })
})

it('lets a paired device read a home and change nothing in it', async () => {
  const id = await pinned(APP, 'one')
  expect(await call('home.read', { projectKey: APP }, PAIRED)).toMatchObject({
    value: { pins: { items: [{ entry: { id } }] } }
  })
  for (const [command, input] of Object.entries({
    'home.note': { expectedRevision: 1, lastOutcome: null, nextStep: 'x' },
    'home.layout': { layout: { compact: true, collapsed: [] } },
    'home.arrange': { id, expectedRevision: 2, after: null },
    'home.open': { item: { kind: 'decision', id: 'ask' } }
  })) {
    const operation = command === 'home.open' ? {} : { operationId: nextOperation() }
    expect(await call(command, { projectKey: APP, ...operation, ...input }, PAIRED)).toMatchObject({
      code: 'read_only'
    })
  }
  expect(host.projectActivity.open).not.toHaveBeenCalled()
  await expect(call('home.read', { projectKey: TWIN }, PAIRED)).rejects.toThrow('scope_denied')
})

const section = (name: string, projectKey = APP) =>
  call('home.section', { projectKey, section: name })

it('says that an owner is off, slow or broken instead of showing nothing', async () => {
  const id = await pinned(APP, 'one')
  host.requests.send.mockResolvedValue({ available: false, reason: 'not_enabled' })
  host.projectActivity.decisions.mockRejectedValue(new Error('unsupported_contract'))
  host.projectActivity.sessions.mockReturnValue(new Promise(() => {}))
  const slow = section('sessions')
  const unavailable = {
    ok: true,
    value: { state: 'unavailable', checkedAt: NOW, items: [], total: 0 }
  }
  for (const name of ['workstreams', 'runs', 'decisions']) {
    expect(await section(name)).toEqual(unavailable)
  }
  expect(await pinsOf()).toEqual([id])
  await vi.advanceTimersByTimeAsync(8_000)
  expect(await slow).toEqual(unavailable)
})

it('shows nothing that an owner answered after the project was taken away', async () => {
  host.projectActivity.decisions.mockImplementation(async () => {
    host.approved = [TWIN]
    return { decisions: [{ id: 'ask', title: 'Merge?', from: 'App', since: NOW }], total: 1 }
  })
  await expect(section('decisions')).rejects.toThrow('scope_denied')
  await expect(call('home.read', { projectKey: APP })).rejects.toThrow('scope_denied')
})

it('caps what it lists and says when it could not tell everything', async () => {
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `chat-${index}`,
    title: `Chat ${index}`,
    agent: 'claude',
    workspaceName: 'main',
    state: index === 11 ? ('unknown' as const) : ('idle' as const)
  }))
  host.projectActivity.sessions.mockResolvedValue({ sessions, total: 60 })
  expect(await section('sessions')).toMatchObject({
    value: { state: 'partial', total: 60, items: sessions.slice(0, 10) }
  })
})

const RUN = {
  runId: 'run_1',
  pipelineName: 'Ship it',
  status: 'completed',
  startedAt: new Date(NOW - 60_000).toISOString(),
  finishedAt: new Date(NOW - 30_000).toISOString(),
  outputs: [{ id: 'run_1:abc', path: 'reports/summary.md' }],
  outputCount: 1
}
type Proof = { delivery?: string; status?: string; staleAt?: number }

function answerRuns(runs: object[], proof: Proof | null) {
  host.requests.send.mockResolvedValue({
    available: true,
    result: { runs, total: runs.length }
  })
  host.liveResources.open.mockImplementation(async ({ projectKey, resource }) => ({
    status: 'open' as const,
    frame: {
      contract: 1 as const,
      kind: 'snapshot' as const,
      expiresAt: NOW + 300_000,
      address: {
        version: 1 as const,
        hostId: 'local',
        projectKey,
        provider: resource.provider,
        type: resource.type,
        key: resource.key,
        keyspace: 1,
        schema: 1
      },
      reset: null,
      cursor: { schema: 1, epoch: 'e1', revision: 1 },
      freshness: { observedAt: NOW - 1_000, staleAt: proof?.staleAt ?? null },
      coverage: { state: 'complete' as const, missing: [] },
      health: { state: 'healthy' as const, reason: null },
      records: proof
        ? [
            {
              id: 'summary',
              value: {
                delivery: 'verified',
                status: 'completed',
                verification: { verified: 2, required: 2 },
                ...proof
              }
            }
          ]
        : []
    }
  }))
}
const verificationOf = async () => {
  const answer = z
    .object({ value: z.object({ items: z.array(z.object({ verification: z.unknown() })) }) })
    .parse(await section('runs'))
  return answer.value.items.map(({ verification }) => verification)
}

it('tells what a run created apart from what was verified about it', async () => {
  answerRuns([RUN, { ...RUN, runId: 'run_2', status: 'running', finishedAt: null }], {})
  expect(await section('runs')).toEqual({
    ok: true,
    value: {
      state: 'ready',
      checkedAt: NOW,
      total: 2,
      items: [
        {
          id: 'run_1',
          name: 'Ship it',
          status: 'completed',
          startedAt: NOW - 60_000,
          finishedAt: NOW - 30_000,
          outputs: [{ id: 'run_1:abc', name: 'summary.md' }],
          outputCount: 1,
          verification: {
            state: 'verified',
            verified: 2,
            required: 2,
            validUntil: NOW + 300_000
          }
        },
        expect.objectContaining({ id: 'run_2', status: 'running', verification: null })
      ]
    }
  })
  expect(host.liveResources.open).toHaveBeenCalledOnce()
})

it.each<[string, Proof | null]>([
  ['is out of date', { staleAt: NOW - 500 }],
  ['is about an earlier attempt', { status: 'running' }],
  ['has no summary', null],
  ['is in words this version does not know', { delivery: 'shipped' }]
])('never calls a run verified when its proof %s', async (_reason, proof) => {
  answerRuns([RUN], proof)
  expect(await verificationOf()).toEqual([{ state: 'unknown' }])
  expect(await section('runs')).toMatchObject({ value: { state: 'partial' } })
})

it('opens a decision on the surface that asked, and says when it is gone', async () => {
  const open = () => call('home.open', { projectKey: APP, item: { kind: 'decision', id: 'ask' } })
  expect(await open()).toEqual({ ok: true, value: { opened: true, state: 'available' } })
  expect(host.projectActivity.open).toHaveBeenCalledExactlyOnceWith({
    projectKey: APP,
    item: { kind: 'decision', id: 'ask' }
  })
  host.projectActivity.open.mockResolvedValue({ result: 'missing' })
  expect(await open()).toEqual({ ok: true, value: { opened: false, state: 'missing' } })
})

it('lists a home in the sidebar for each approved scope, with its next step', async () => {
  await change('home.note', {
    expectedRevision: 1,
    lastOutcome: null,
    nextStep: 'Watch\nthen ship'
  })
  host.approved = [APP, NOTES]
  expect(await homeSidebar(context(DESKTOP), () => {})).toEqual({
    sidebarItems: [
      { projectKey: APP, resourceId: 'home', title: 'App', description: 'Watch' },
      { projectKey: NOTES, resourceId: 'home', title: 'Notes' }
    ]
  })
})
