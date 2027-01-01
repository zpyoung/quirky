import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import { TRACE_LIMITS, type TraceObservationScope } from '../../shared/trace-observation'
import { costEvent, requestContext, usageBody } from './trace-cost-test-fixture'
import Database from '../sqlite/sync-database'
import {
  TraceObservationService,
  type TraceEnableRequest,
  type TraceSessionCaller
} from './trace-observation-service'
import { TraceObservationError } from './trace-observation-error'
import { retentionAdvice, type RetentionAdviceInput } from './trace-retention-advice'
import type { CollectedTrace } from './collected-trace-events'
import {
  ALPHA,
  ALPHA_HOLDOUT,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  FakeExporter,
  toolEvent,
  TRACE_CATALOG,
  retentionTracePrefix
} from './trace-observation-test-fixture'

const DAY_MS = 24 * 60 * 60_000
const PAGE = { limit: 256 }

let root: string
let now: number
let hostId: string
let service: TraceObservationService
let exporter: FakeExporter
let logged: string[]

const directory = (): string => join(root, 'trace-observation')

function session(workspaceId = ALPHA_WORKSPACE, sessionId = 'session-raw-id'): TraceSessionCaller {
  return {
    record: {
      sessionId,
      provider: 'pi',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: 'git-worktree'
      }
    },
    holdsProof: true
  }
}

type GrantListener = Parameters<TraceObservationService['onGrantChange']>[0]

async function startService(onGrantChange: GrantListener = () => undefined): Promise<void> {
  service = new TraceObservationService({
    directory: directory(),
    hostId: async () => hostId,
    consentHost: async () => hostId,
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  service.connectStore(exporter)
  service.onGrantChange(onGrantChange)
  await service.start()
  await service.settled()
}

async function restart(onGrantChange?: GrantListener): Promise<void> {
  service.stop()
  exporter = new FakeExporter(join(root, 'exporter.json'))
  await startService(onGrantChange)
}

const enable = (request: Partial<TraceEnableRequest> = {}): Promise<TraceObservationScope> =>
  service.enable({
    project: ALPHA,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: {
      maxAgeDays: TRACE_LIMITS.maxAgeDays.default,
      maxBytes: TRACE_LIMITS.maxBytes.default
    },
    ...request
  })

/** Opens the collection and sends one tool call for each ID. */
async function send(
  ids: string[],
  caller = session(),
  fields?: Record<string, unknown>
): Promise<{ collection: string; batch: unknown[]; receipts: unknown[] }> {
  const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
  const batch = ids.map((id) => toolEvent(id, scope, now, fields))
  return { collection, batch, receipts: await service.ingest(caller, collection, batch) }
}

const refusal = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => 'allowed',
    (error: unknown) => (error instanceof TraceObservationError ? error.refusal : error)
  )

async function firstTypes(): Promise<string[]> {
  const page = await service.readAsPerson(ALPHA, 'pi', { limit: 2 })
  return page.status === 'page' ? page.events.map(({ type }) => type) : []
}

const databaseBytes = (): string =>
  readdirSync(directory())
    .map((file) => readFileSync(join(directory(), file), 'latin1'))
    .join('')

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trace-observation-'))
  now = Date.parse('2026-12-24T12:00:00.000Z')
  hostId = 'host-raw-id'
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.join(' ')))
  }
  exporter = new FakeExporter(join(root, 'exporter.json'))
  await startService()
})

afterEach(() => {
  service.stop()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('the Observe grant', () => {
  it('is off, and writes nothing, until a person enables one project and agent', async () => {
    expect(await refusal(service.openCollection(session(), TRAJECTORY_CAPABILITIES))).toBe(
      'not_enabled'
    )
    expect(await service.status()).toEqual({ scopes: [] })
    expect(readdirSync(root)).toEqual(['exporter.json'])

    await enable()

    expect((await send(['call-1'])).receipts).toEqual([{ status: 'accepted', reason: null }])
    expect(
      await refusal(service.openCollection(session(BETA_WORKSPACE), TRAJECTORY_CAPABILITIES))
    ).toBe('not_enabled')
  })

  it('refuses holdouts, workspaces and branches outside it, and unproven sessions', async () => {
    const open = (caller: TraceSessionCaller): Promise<unknown> =>
      refusal(service.openCollection(caller, TRAJECTORY_CAPABILITIES))

    await enable({ holdouts: [ALPHA_HOLDOUT] })
    expect(await open(session(ALPHA_HOLDOUT))).toBe('held_out')
    expect(await open({ ...session(), holdsProof: false })).toBe('session_unproven')
    await enable({ workspaces: [ALPHA_WORKSPACE] })
    expect(await open(session(ALPHA_HOLDOUT))).toBe('workspace_out_of_scope')
    await enable({ branches: ['main'] })
    expect(await open(session(ALPHA_HOLDOUT))).toBe('branch_out_of_scope')
    expect(await open(session())).toBe('allowed')
    expect(await refusal(enable({ holdouts: [BETA_WORKSPACE] }))).toBe('workspace_not_found')
  })

  it('does not follow a profile that is copied to another host', async () => {
    await enable()
    await send(['call-1'])
    hostId = 'another-host'
    await restart()

    expect((await service.status()).scopes).toMatchObject([
      { state: 'stopped', stored: { events: 1 } }
    ])
  })
})

describe('what is kept', () => {
  it('has no seeded marker in storage, exports, logs, status or reads', async () => {
    const markers = ['prompt', 'command', 'path', 'result', 'exception', 'secret'].map(
      (source) => `leakmarker_${source}`
    )
    const [prompt, command, path, result, exception, secret] = markers
    await enable({ exportTo: [exporter.id] })
    const sent = await send([prompt!], session(), {
      name: command,
      call: path,
      span: result,
      coverage: { status: 'partial', missing: [exception] },
      actor: { kind: 'agent', id: secret },
      source: { id: secret, epoch: path, sequence: 1 }
    })
    const malformed = await service.ingest(session(), sent.collection, [
      { ...toolEvent('call-2', { project: 'p', host: 'h', session: 's' }, now), note: secret },
      secret,
      { version: 1, id: prompt, error: exception }
    ])
    await service.settled()

    expect(sent.receipts).toEqual([{ status: 'accepted', reason: null }])
    expect(malformed.map((receipt) => receipt.status)).not.toContain('accepted')
    const page = await service.readAsSession(session(), undefined, PAGE)
    expect(page).toMatchObject({ status: 'page', events: [{ type: 'tool' }] })
    expect(exporter.read().exported).toHaveLength(1)
    const everywhere = [
      databaseBytes(),
      exporter.text(),
      logged.join('\n'),
      JSON.stringify([sent.receipts, malformed, page, await service.status()])
    ].join('\n')
    for (const raw of ['leakmarker', 'session-raw-id', 'host-raw-id']) {
      expect(everywhere).not.toContain(raw)
    }
  })

  it('rejects an event that its own redaction would make unreadable, so reads keep working', async () => {
    await enable()
    const { collection, scope } = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    const launch = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries).find(
      (event) => event.type === 'launch'
    )!
    const { run, attempt } = launch.scope
    // Valid as sent. Redaction gives the raw host ID this host's handle, so the attempt becomes its own parent.
    const ownParent = {
      ...launch,
      observedAt: new Date(now).toISOString(),
      origin: {
        kind: 'fork',
        parent: { host: hostId, session: 'another', run, attempt },
        at: { unknown: 'not_reported' }
      },
      scope: { ...launch.scope, ...scope }
    }

    expect(
      await service.ingest(session(), collection, [ownParent, toolEvent('call-1', scope, now)])
    ).toEqual([
      { status: 'rejected', reason: 'malformed_event' },
      { status: 'accepted', reason: null }
    ])
    expect(await service.readAsPerson(ALPHA, 'pi', PAGE)).toMatchObject({
      events: [{ type: 'tool' }],
      coverage: { refused: 1 }
    })
  })

  it('stays within the age and byte limits and reports what it dropped', async () => {
    await enable({ limits: { maxAgeDays: 1, maxBytes: TRACE_LIMITS.maxBytes.minimum } })
    const first = await send(['old-call'])
    now += DAY_MS + 1
    expect(await service.readAsSession(session(), undefined, PAGE)).toMatchObject({ events: [] })

    for (let batch = 0; batch < 8; batch += 1) {
      await send(Array.from({ length: 256 }, (_, index) => `call-${batch}-${index}`))
    }

    const [scope] = (await service.status()).scopes
    expect(scope!.stored!.bytes).toBeLessThanOrEqual(TRACE_LIMITS.maxBytes.minimum)
    expect(scope!.stored!.events).toBeGreaterThan(256)
    const dropped = 8 * 256 + 1 - scope!.stored!.events
    expect(await service.readAsSession(session(), undefined, PAGE)).toMatchObject({
      coverage: { removed: dropped }
    })
    expect(await service.ingest(session(), first.collection, first.batch)).toEqual([
      { status: 'rejected', reason: 'erased' }
    ])
  })

  it('keeps an attempt’s launch past the byte limit, but not past the age limit', async () => {
    await enable({ limits: { maxAgeDays: 1, maxBytes: TRACE_LIMITS.maxBytes.minimum } })
    const { collection, scope } = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    const launch = TRAJECTORY_SCENARIOS.flatMap(({ deliveries }) => deliveries).find(
      (event) => event.type === 'launch'
    )!
    const call = toolEvent('first-call', scope, now)
    const observedAt = new Date(now).toISOString()
    await service.ingest(session(), collection, [
      { ...launch, observedAt, scope: call.scope },
      call
    ])
    const [held] = await firstTypes()
    expect(held).toBe('launch')

    for (let batch = 0; batch < 8; batch += 1) {
      now += 1
      await send(Array.from({ length: 256 }, (_, index) => `call-${batch}-${index}`))
    }
    const [scoped] = (await service.status()).scopes
    expect(scoped!.stored!.bytes).toBeLessThanOrEqual(TRACE_LIMITS.maxBytes.minimum)
    expect(scoped!.lost!.removed).toBeGreaterThan(256)
    expect(await firstTypes()).toEqual(['launch', 'tool'])

    now += DAY_MS
    await send(['last-call'])
    expect(await firstTypes()).toEqual(['tool', 'tool'])
  })
})

describe('reading', () => {
  it('gives a session its own project only, and refuses a cursor from another one', async () => {
    await enable()
    await enable({ project: BETA })
    await send(['alpha-1', 'alpha-2'])
    await send(['beta-1'], session(BETA_WORKSPACE))
    const alpha = await service.readAsSession(session(), undefined, { limit: 1 })

    expect(alpha).toMatchObject({ status: 'page', more: true })
    expect(await refusal(service.readAsSession(session(BETA_WORKSPACE), ALPHA, PAGE))).toBe(
      'cross_project'
    )
    const cursor = alpha.status === 'page' ? alpha.cursor : ''
    expect(
      await service.readAsSession(session(BETA_WORKSPACE), undefined, { ...PAGE, cursor })
    ).toEqual({ status: 'reset', reason: 'unknown_cursor' })
    expect(await service.readAsSession(session(), undefined, { ...PAGE, cursor })).toMatchObject({
      events: [{ type: 'tool' }],
      more: false
    })
  })
})

describe('stop and erase', () => {
  it('stop ends collection and agent reads at once but keeps history for the person', async () => {
    await enable()
    const { collection, batch } = await send(['call-1'])

    const stopped = await service.stopCollecting(ALPHA, 'pi')

    expect(stopped).toMatchObject({ state: 'stopped', stored: { events: 1 }, deletions: [] })
    expect(await refusal(service.ingest(session(), collection, batch))).toBe('not_enabled')
    expect(await refusal(service.readAsSession(session(), undefined, PAGE))).toBe('not_enabled')
    expect(await service.readAsPerson(ALPHA, 'pi', PAGE)).toMatchObject({ events: [{}] })
    await enable()
    expect((await send(['call-2'])).collection).not.toBe(collection)
  })

  it('refuses what a producer saw while Observe was off, or can’t date', async () => {
    await enable()
    now += 1000
    await service.stopCollecting(ALPHA, 'pi')
    const seenWhileOff = now + 1000
    now += 2000
    await enable()

    const { collection, scope } = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    expect(
      await service.ingest(session(), collection, [
        toolEvent('while-off', scope, seenWhileOff),
        toolEvent('undated', scope, now, { observedAt: { unknown: 'not_reported' } }),
        toolEvent('while-on', scope, now)
      ])
    ).toEqual([
      { status: 'rejected', reason: 'before_consent' },
      { status: 'rejected', reason: 'time_unproven' },
      { status: 'accepted', reason: null }
    ])
  })

  it('refuses erased events that a producer sends again after a restart', async () => {
    await enable()
    const sent = await send(['call-1'])
    const before = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    now += 1000
    await service.erase(ALPHA, 'pi')
    await restart()
    now += 1000

    const after = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    expect(after.scope.project).not.toBe(before.scope.project)
    expect(await refusal(service.ingest(session(), sent.collection, sent.batch))).toBe(
      'collection_closed'
    )
    const retry = (fields: Record<string, unknown>) =>
      service.ingest(session(), after.collection, [toolEvent('call-1', after.scope, now, fields)])
    // The same event again, with its time changed, with no time, and as a later revision.
    expect(await retry({ observedAt: '2026-12-24T12:00:00.000Z' })).toMatchObject([
      { reason: 'erased' }
    ])
    expect(await retry({})).toMatchObject([{ reason: 'erased' }])
    expect(await retry({ revision: 9 })).toMatchObject([{ reason: 'erased' }])
    expect(
      await service.ingest(session(), after.collection, [
        toolEvent('call-new', after.scope, now, { observedAt: { unknown: 'not_reported' } }),
        toolEvent('call-newer', after.scope, now)
      ])
    ).toEqual([
      { status: 'rejected', reason: 'time_unproven' },
      { status: 'accepted', reason: null }
    ])
  })

  it('serves other chats while a long history is erased, and refuses its events meanwhile', async () => {
    await enable()
    await enable({ project: BETA })
    const names = Array.from({ length: 1000 }, (_, index) => `call-${index}`)
    for (let from = 0; from < names.length; from += 250) {
      await send(names.slice(from, from + 250))
    }
    now += 1000

    const erasing = service.erase(ALPHA, 'pi')
    // The erase has noted its time by now, so only the event's own tombstone can refuse it.
    await service.status()
    now += 1000
    expect((await send(['beta-1'], session(BETA_WORKSPACE))).receipts).toMatchObject([
      { status: 'accepted' }
    ])
    expect((await send([names.at(-1)!])).receipts).toMatchObject([{ reason: 'erased' }])
    expect((await service.status(ALPHA)).scopes).toMatchObject([
      { stored: { events: 0 }, deletions: [{ status: 'pending' }] }
    ])
    expect((await erasing).deletions).toMatchObject([{ status: 'complete' }])
  })

  it('finishes an erase that a quit cut short', async () => {
    await enable()
    await send(Array.from({ length: 200 }, (_, index) => `first-${index}`))
    await send(Array.from({ length: 200 }, (_, index) => `later-${index}`))
    const page = await service.readAsPerson(ALPHA, 'pi', { limit: 1 })
    const [kept] = page.status === 'page' ? page.events : []
    const erasing = refusal(service.erase(ALPHA, 'pi'))
    await service.status()
    expect((await service.status()).scopes[0]!.deletions).toMatchObject([{ status: 'pending' }])
    service.stop()
    expect(await erasing).toBe('storage_unavailable')
    await startService()

    expect((await service.status()).scopes[0]!.deletions).toMatchObject([{ status: 'complete' }])
    expect(databaseBytes()).not.toContain(kept!.id)
  })

  it('keeps an erase pending while event storage is offline, and finishes it after a restart', async () => {
    await enable()
    const { batch } = await send(['call-1'])
    service.stop()
    const events = join(directory(), 'events.sqlite')
    renameSync(events, `${events}.away`)
    mkdirSync(events)
    await startService()
    now += 1000

    const erased = await service.erase(ALPHA, 'pi')
    expect(erased).toMatchObject({
      stored: null,
      deletions: [{ status: 'pending', stores: [{ id: 'quirky.host', lastFailure: 'offline' }] }]
    })
    expect(await refusal(service.readAsPerson(ALPHA, 'pi', PAGE))).toBe('storage_unavailable')

    service.stop()
    rmSync(events, { recursive: true })
    renameSync(`${events}.away`, events)
    await startService()

    expect((await service.status()).scopes).toMatchObject([
      { stored: { events: 0, bytes: 0 }, deletions: [{ status: 'complete' }] }
    ])
    const { collection } = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    expect(await service.ingest(session(), collection, batch)).toMatchObject([
      { status: 'rejected' }
    ])
  })

  it('revokes a queued export and a retry in flight, and neither returns after a restart', async () => {
    await enable({ exportTo: [exporter.id] })
    let release = (): void => {}
    exporter.hang = new Promise((resolve) => {
      release = resolve
    })
    const inFlight = await send(['leakmarker-in-flight'])
    await vi.waitFor(() => expect(exporter.read().retries).toHaveLength(1))
    const queued = await send(['leakmarker-queued'])
    const [stale] = exporter.read().retries
    const names = stale!.events.map((event) => event.id)

    now += 1000
    exporter.offline = true
    await service.stopCollecting(ALPHA, 'pi')
    const erased = await service.erase(ALPHA, 'pi')
    expect(erased.state).toBe('stopped')
    expect(erased.deletions).toMatchObject([
      {
        status: 'pending',
        stores: [
          { id: 'fake.exporter', holds: ['queue', 'index'], acknowledgedAt: null },
          { id: 'quirky.host', acknowledgedAt: expect.any(String) }
        ]
      }
    ])
    release()
    await service.settled()
    expect((await service.status()).scopes[0]!.deletions[0]).toMatchObject({
      status: 'pending',
      stores: [{ lastFailure: 'offline', attempts: 1 }, {}]
    })

    // The exporter comes back with the retry still in its own queue.
    await restart()
    expect((await service.status()).scopes[0]!.deletions[0]!.status).toBe('complete')
    exporter.flush()
    const { purges, ...held } = exporter.read()
    expect(held).toEqual({ retries: [], exported: [] })
    expect(purges).toEqual([
      {
        version: 1,
        purge: erased.deletions[0]!.id,
        collections: [inFlight.collection],
        requestedAt: '2026-12-24T12:00:01.000Z'
      }
    ])

    await enable({ exportTo: [exporter.id] })
    const { collection, scope } = await service.openCollection(session(), TRAJECTORY_CAPABILITIES)
    for (const batch of [inFlight.batch, queued.batch]) {
      expect(await refusal(service.ingest(session(), inFlight.collection, batch))).toBe(
        'collection_closed'
      )
      const rescoped = batch.map((_, index) =>
        toolEvent(['leakmarker-in-flight', 'leakmarker-queued'][index]!, scope, now)
      )
      expect(await service.ingest(session(), collection, rescoped)).toMatchObject([
        { status: 'rejected', reason: 'erased' }
      ])
    }
    await service.settled()
    const everywhere = `${databaseBytes()}\n${exporter.text()}\n${logged.join('\n')}`
    for (const gone of ['leakmarker', ...names]) {
      expect(everywhere).not.toContain(gone)
    }
  })
})

describe('what stood in a request', () => {
  const spend = async (caller: TraceSessionCaller) => {
    const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
    const event = costEvent(
      1,
      usageBody(1, [10, 5, 0, 90]),
      {},
      requestContext({
        system: ['raw-system-print', 'raw-undated-print'],
        said: ['raw-said-print']
      })
    )
    const sent = {
      ...event,
      observedAt: new Date(now).toISOString(),
      scope: { ...event.scope, ...scope }
    }
    expect(await service.ingest(caller, collection, [sent])).toMatchObject([{ status: 'accepted' }])
  }
  const prints = async (project: string): Promise<string[]> => {
    const page = await service.readAsPerson(project, 'pi', PAGE)
    return page.status === 'page'
      ? Object.values(page.contexts).flatMap((context) =>
          'request' in context && context.request
            ? context.request.segments.map(({ fingerprint }) => fingerprint)
            : []
        )
      : []
  }

  it('can’t be compared between projects, and is erased with the grant', async () => {
    await enable()
    await enable({ project: BETA })
    await spend(session())
    await spend(session(BETA_WORKSPACE))
    const [alpha, beta] = [await prints(ALPHA), await prints(BETA)]
    expect(alpha).toHaveLength(3)
    expect(beta).toHaveLength(3)
    expect(alpha.filter((print) => beta.includes(print))).toEqual([])
    expect(databaseBytes()).not.toContain('raw-system-print')

    await service.erase(ALPHA, 'pi')
    await service.settled()
    expect(await prints(ALPHA)).toEqual([])
    expect(alpha.filter((print) => databaseBytes().includes(print))).toEqual([])
    expect(beta.every((print) => databaseBytes().includes(print))).toBe(true)
  })

  it('is told of one chat only while that chat’s collection is open', async () => {
    await enable()
    const [mine, other] = [session(), session(ALPHA_WORKSPACE, 'other-raw-id')]
    await spend(mine)
    const collected = await service.collectedOfChat(other.record)
    expect(collected.events).toHaveLength(1)
    expect(collected.events[0]?.scope.session).not.toBe(collected.session)
    expect((await service.collectedOfChat(mine.record)).session).toBe(
      collected.events[0]?.scope.session
    )
    await service.stopCollecting(ALPHA, 'pi')
    expect(await refusal(service.collectedOfChat(mine.record))).toBe('not_enabled')
    // The person can still read the project's history.
    expect((await service.collectedAsPerson(ALPHA, 'pi')).events).toHaveLength(1)
  })
})

describe('retention advice over a collected trace', () => {
  it('recommends from the prefix, keeps the proposal when the future arrives, and refuses denied evidence', async () => {
    await enable()
    const caller = session()
    const { collection, scope: handles } = await service.openCollection(
      caller,
      TRAJECTORY_CAPABILITIES
    )
    const raw = (id: string, sequence: number, body: object, context?: unknown) => ({
      version: 1,
      id,
      revision: 1,
      source: { id: 'log-1', epoch: 'epoch-1', sequence },
      observedAt: new Date(now + sequence * 1000).toISOString(),
      scope: {
        project: handles.project,
        host: handles.host,
        objectiveRevision: null,
        session: handles.session,
        run: 'run-raw',
        attempt: 'attempt-raw',
        branch: 'main',
        turn: null
      },
      actor: { kind: 'agent', id: null },
      span: `span:${id}`,
      parentSpan: null,
      provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
      snapshot: null,
      coverage: { status: 'complete', missing: [] },
      ...(context ? { context } : {}),
      ...body
    })
    const resultContext = (kind: string) => ({
      version: 1,
      result: { kind, output: 'diag-out', source: 'diag-1', revision: 'rev-1', characters: 8000 }
    })
    const evicting = requestContext({ said: ['hi'] }, undefined, ['diag-out']).context
    const toolBody = {
      type: 'tool',
      call: 'call-1',
      name: 'bash',
      phase: 'ended',
      outcome: 'success',
      durationMs: 1
    }
    const prefix = [
      raw('e1', 1, toolBody, resultContext('read')),
      raw('e2', 2, usageBody(2, [10000, 5, 0, 0]), evicting),
      raw('e3', 3, toolBody, resultContext('recall')),
      raw('e4', 4, usageBody(4, [10000, 5, 0, 0]), evicting),
      raw('e5', 5, toolBody, resultContext('recall')),
      raw('e6', 6, usageBody(6, [10000, 5, 0, 0])),
      raw('e7', 7, {
        type: 'compaction',
        trigger: 'automatic',
        tokensBefore: 50000,
        tokensAfter: 10000,
        outcome: 'success'
      })
    ]
    const future = [
      raw('e8', 8, toolBody, resultContext('recall')),
      raw('e9', 9, { type: 'settlement', target: 'turn', outcome: 'success' })
    ]
    const receipts = await service.ingest(caller, collection, prefix)
    expect(receipts.every(({ status }) => status === 'accepted')).toBe(true)
    const known: RetentionAdviceInput['pinEvidence'] = {
      pinnedOutputs: new Set(),
      deniedOutputs: new Set()
    }
    const provenance = {
      pinRevision: 1,
      pinAsOfMs: now + 5000,
      pinBranch: service.storedName(collection, 'main')
    }
    const first = await service.collectedAsPerson(ALPHA, 'pi')
    const advice = await retentionAdvice({
      events: first.events,
      session: first.session,
      coverageMissing: first.coverage.missing,
      pinEvidence: known,
      ...provenance
    })
    expect(advice.suggestion).toBe('defer_eviction')
    expect(advice.shadowReplay).toMatchObject({
      proposed: 'abstain',
      reason: 'inadequate_evidence',
      retrieval: null
    })

    await service.ingest(caller, collection, future)
    const second = await service.collectedAsPerson(ALPHA, 'pi')
    const afterFuture = await retentionAdvice({
      events: second.events,
      session: second.session,
      coverageMissing: second.coverage.missing,
      pinEvidence: known,
      ...provenance
    })
    expect(afterFuture.shadowReplay?.proposed).toBe(advice.shadowReplay?.proposed)
    expect(afterFuture.shadowReplay?.reason).toBe(advice.shadowReplay?.reason)
    expect(afterFuture.comparison?.verdict).toBe('supported')

    const denied = await retentionAdvice({
      events: second.events,
      session: second.session,
      coverageMissing: second.coverage.missing,
      pinEvidence: {
        pinnedOutputs: new Set(),
        deniedOutputs: new Set([service.storedName(collection, 'diag-out')])
      },
      ...provenance
    })
    expect(denied.suggestion).toBe('none')
    expect(denied.shadowReplay).toMatchObject({ proposed: null, reason: 'withheld_reference' })
  })

  it('reads retrieval only from the granted project collection and honours revocation', async () => {
    await enable()
    const callerA = session(ALPHA_WORKSPACE, 'session-a')
    const callerB = session(ALPHA_WORKSPACE, 'session-b')
    const openA = await service.openCollection(callerA, TRAJECTORY_CAPABILITIES)
    const openB = await service.openCollection(callerB, TRAJECTORY_CAPABILITIES)
    expect(openB.collection).toBe(openA.collection)
    const rawFor =
      (handles: typeof openA.scope, run: string) =>
      (id: string, sequence: number, body: object, context?: unknown) => ({
        version: 1,
        id,
        revision: 1,
        source: { id: 'log-1', epoch: 'epoch-1', sequence },
        observedAt: new Date(now + sequence * 1000).toISOString(),
        scope: {
          project: handles.project,
          host: handles.host,
          objectiveRevision: null,
          session: handles.session,
          run,
          attempt: 'attempt-raw',
          branch: 'main',
          turn: null
        },
        actor: { kind: 'agent', id: null },
        span: `span:${id}`,
        parentSpan: null,
        provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
        snapshot: null,
        coverage: { status: 'complete', missing: [] },
        ...(context ? { context } : {}),
        ...body
      })
    const rawA = rawFor(openA.scope, 'run-a')
    const rawB = rawFor(openB.scope, 'run-b')
    const candidate = [
      rawA('f1', 1, {
        type: 'tool',
        call: 'call:f1',
        name: 'bash',
        phase: 'ended',
        outcome: 'failure',
        durationMs: 1
      }),
      rawA('f2', 2, {
        type: 'edit',
        file: 'diag-1',
        change: 'modified',
        addedLines: 1,
        removedLines: 1
      }),
      rawA('f3', 3, {
        type: 'check',
        check: 'unit',
        status: 'passed',
        evidence: [{ id: 'ev-1', digest: null }]
      })
    ]
    const resultContext = (kind: string) => ({
      version: 1,
      result: { kind, output: 'diag-out', source: 'diag-1', revision: 'rev-1', characters: 8000 }
    })
    const evicting = requestContext({ said: ['hi'] }, undefined, ['diag-out']).context
    const toolBody = {
      type: 'tool',
      call: 'call-1',
      name: 'bash',
      phase: 'ended',
      outcome: 'success',
      durationMs: 1
    }
    const subject = [
      rawB('e1', 4, toolBody, resultContext('read')),
      rawB('e2', 5, usageBody(5, [10000, 5, 0, 0]), evicting),
      rawB('e3', 6, toolBody, resultContext('recall')),
      rawB('e4', 7, usageBody(7, [10000, 5, 0, 0]), evicting),
      rawB('e5', 8, toolBody, resultContext('recall')),
      rawB('e6', 9, {
        type: 'tool',
        call: 'call:e6',
        name: 'bash',
        phase: 'ended',
        outcome: 'failure',
        durationMs: 1
      }),
      rawB('e7', 10, {
        type: 'compaction',
        trigger: 'automatic',
        tokensBefore: 50000,
        tokensAfter: 10000,
        outcome: 'success'
      })
    ]
    await service.ingest(callerA, openA.collection, candidate)
    await service.ingest(callerB, openB.collection, subject)
    const known: RetentionAdviceInput['pinEvidence'] = {
      pinnedOutputs: new Set(),
      deniedOutputs: new Set()
    }
    const provenance = {
      pinRevision: 1,
      pinAsOfMs: now + 5000,
      pinBranch: service.storedName(openA.collection, 'main')
    }
    const project = await service.collectedAsPerson(ALPHA, 'pi')
    expect(project.revoked).toBe(false)
    const projectAdvice = await retentionAdvice({
      events: project.events,
      session: project.session,
      coverageMissing: project.coverage.missing,
      pinEvidence: known,
      ...provenance,
      revoked: project.revoked
    })
    expect(projectAdvice.shadowReplay?.retrieval).toEqual({
      candidates: 1,
      verified: 1,
      applicable: 0
    })

    const chat = await service.collectedOfChat(callerB.record)
    const chatAdvice = await retentionAdvice({
      events: chat.events,
      session: chat.session,
      coverageMissing: chat.coverage.missing,
      pinEvidence: known,
      ...provenance,
      revoked: chat.revoked
    })
    expect(chatAdvice.shadowReplay?.retrieval).toBeNull()
    expect(chatAdvice.shadowReplay?.missing).toContain('retrieval_evidence_unavailable')

    await service.stopCollecting(ALPHA, 'pi')
    const revokedTrace = await service.collectedAsPerson(ALPHA, 'pi')
    expect(revokedTrace.revoked).toBe(true)
    const revokedAdvice = await retentionAdvice({
      events: revokedTrace.events,
      session: revokedTrace.session,
      coverageMissing: revokedTrace.coverage.missing,
      pinEvidence: known,
      ...provenance,
      revoked: revokedTrace.revoked
    })
    expect(revokedAdvice.suggestion).toBe('none')
    expect(revokedAdvice.missing).toContain('grant_revoked')
    expect(revokedAdvice.shadowReplay).toBeNull()
    expect(revokedAdvice.comparison).toBeNull()
  })
})

describe('retention control', () => {
  async function ingestPrefix(caller: TraceSessionCaller = session()) {
    const { collection, scope: handles } = await service.openCollection(
      caller,
      TRAJECTORY_CAPABILITIES
    )
    const receipts = await service.ingest(caller, collection, retentionTracePrefix(handles, now))
    expect(receipts.every(({ status }) => status === 'accepted')).toBe(true)
    return { caller, collection }
  }

  const setControl = (
    expectedRevision: number,
    extra: {
      branch?: string
      sessionId?: string
      pinnedOutputs?: string[]
      deniedOutputs?: string[]
    } = {}
  ) =>
    service.setRetentionControl({
      project: ALPHA,
      agent: 'pi',
      branch: extra.branch ?? 'main',
      ...(extra.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
      pinnedOutputs: extra.pinnedOutputs ?? [],
      deniedOutputs: extra.deniedOutputs ?? [],
      expectedRevision
    })

  const adviceFor = (trace: CollectedTrace) =>
    retentionAdvice({
      events: trace.events,
      session: trace.session,
      coverageMissing: trace.coverage.missing,
      pinEvidence: trace.pinEvidence,
      pinRevision: trace.pinRevision ?? undefined,
      pinAsOfMs: trace.pinAsOfMs ?? undefined,
      pinBranch: trace.pinBranch,
      revoked: trace.revoked
    })

  it('supplies pinned and denied evidence from the recorded control and refuses stale revisions', async () => {
    await enable()
    const base = now
    const { collection } = await ingestPrefix()

    const unattested = await service.collectedAsPerson(ALPHA, 'pi')
    expect(unattested.pinEvidence).toBeNull()
    expect((await adviceFor(unattested)).missing).toContain('pin_evidence_unavailable')

    now = base + 5000
    const recorded = await setControl(0)
    expect(recorded).toEqual({
      status: 'set',
      control: {
        revision: 1,
        asOfMs: base + 5000,
        active: true,
        branch: service.storedName(collection, 'main'),
        session: null,
        pinnedOutputs: [],
        deniedOutputs: []
      }
    })
    const attested = await service.collectedAsPerson(ALPHA, 'pi')
    expect(attested).toMatchObject({
      pinRevision: 1,
      pinBranch: service.storedName(collection, 'main')
    })
    expect((await adviceFor(attested)).suggestion).toBe('defer_eviction')

    expect(await setControl(0)).toEqual({ status: 'conflict', currentRevision: 1 })

    await setControl(1, { deniedOutputs: ['diag-out'] })
    const deniedAdvice = await adviceFor(await service.collectedAsPerson(ALPHA, 'pi'))
    expect(deniedAdvice.suggestion).toBe('none')
    expect(deniedAdvice.shadowReplay).toMatchObject({
      proposed: null,
      reason: 'withheld_reference'
    })

    await setControl(2, { pinnedOutputs: ['diag-out'] })
    const pinnedAdvice = await adviceFor(await service.collectedAsPerson(ALPHA, 'pi'))
    expect(pinnedAdvice.suggestion).toBe('defer_eviction')
    expect(pinnedAdvice.reasons).toContain('pinned_evicted')

    expect(
      await service.clearRetentionControl({ project: ALPHA, agent: 'pi', expectedRevision: 2 })
    ).toEqual({ status: 'conflict', currentRevision: 3 })
    expect(
      await service.clearRetentionControl({ project: ALPHA, agent: 'pi', expectedRevision: 3 })
    ).toMatchObject({
      status: 'cleared',
      control: { revision: 4, active: false, pinnedOutputs: [], deniedOutputs: [] }
    })
    expect((await service.collectedAsPerson(ALPHA, 'pi')).pinEvidence).toBeNull()
    expect(await setControl(3)).toEqual({ status: 'conflict', currentRevision: 4 })
    expect(await setControl(4)).toMatchObject({ status: 'set', control: { revision: 5 } })
    expect((await service.collectedAsPerson(ALPHA, 'pi')).pinEvidence).not.toBeNull()

    await service.stopCollecting(ALPHA, 'pi')
    const revokedTrace = await service.collectedAsPerson(ALPHA, 'pi')
    expect(revokedTrace.revoked).toBe(true)
    const revokedAdvice = await adviceFor(revokedTrace)
    expect(revokedAdvice.suggestion).toBe('none')
    expect(revokedAdvice.missing).toContain('grant_revoked')
    expect(
      await service.clearRetentionControl({ project: ALPHA, agent: 'pi', expectedRevision: 5 })
    ).toMatchObject({ status: 'cleared', control: { revision: 6, active: false } })
    expect((await service.collectedAsPerson(ALPHA, 'pi')).pinEvidence).toBeNull()
  })

  it('gains the retention table on reopen without losing grants or events', async () => {
    await enable()
    const base = now
    await ingestPrefix()
    now = base + 5000
    await setControl(0)

    service.stop()
    const dropped = new Database(join(directory(), 'control.sqlite'))
    try {
      dropped.exec('DROP TABLE retention_control')
    } finally {
      dropped.close()
    }
    await startService()

    const reopened = await service.collectedAsPerson(ALPHA, 'pi')
    expect(reopened.events.length).toBeGreaterThan(0)
    expect(reopened.pinEvidence).toBeNull()
    expect((await service.status()).scopes).toMatchObject([{ project: ALPHA, state: 'observing' }])
    expect(await setControl(0)).toMatchObject({ status: 'set', control: { revision: 1 } })
  })

  it('refuses advice from a control attested for another branch or after the cut', async () => {
    await enable()
    const base = now
    await ingestPrefix()

    now = base + 5000
    await setControl(0, { branch: 'dev' })
    const wrongBranch = await adviceFor(await service.collectedAsPerson(ALPHA, 'pi'))
    expect(wrongBranch.suggestion).toBe('none')
    expect(wrongBranch.missing).toContain('pin_denial_branch_mismatch')

    now = base + 9000
    await setControl(1)
    const future = await adviceFor(await service.collectedAsPerson(ALPHA, 'pi'))
    expect(future.suggestion).toBe('none')
    expect(future.missing).toContain('pin_denial_future_evidence')
  })

  it('scopes the control to the one chat it names', async () => {
    await enable()
    const base = now
    const callerB = session(ALPHA_WORKSPACE, 'session-b')
    await ingestPrefix(callerB)

    now = base + 5000
    await setControl(0, { sessionId: 'session-b', pinnedOutputs: ['diag-out'] })
    const chat = await service.collectedOfChat(callerB.record)
    expect((await adviceFor(chat)).reasons).toContain('pinned_evicted')
    expect((await service.collectedAsPerson(ALPHA, 'pi')).pinEvidence).toBeNull()
    const other = await service.collectedOfChat(session(ALPHA_WORKSPACE, 'session-a').record)
    expect(other.pinEvidence).toBeNull()
  })

  it('erases the control with its collection', async () => {
    await enable()
    const base = now
    await ingestPrefix()

    now = base + 5000
    await setControl(0)
    expect((await service.collectedAsPerson(ALPHA, 'pi')).pinEvidence).not.toBeNull()

    await service.erase(ALPHA, 'pi')
    const after = await service.collectedAsPerson(ALPHA, 'pi')
    expect(after.pinEvidence).toBeNull()
    expect(after.events).toHaveLength(0)
  })
})

describe('grant change notices', () => {
  it('does not notify for a brand-new grant, then notifies once on rotation', async () => {
    const changes: string[] = []
    service.onGrantChange((change) => changes.push(change.project))
    await enable()
    expect(changes).toEqual([])
    await enable()
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatch(/^fp:/)
  })

  it('names every agent of a project whose history expired in one sweep', async () => {
    const claude = session()
    claude.record.provider = 'claude'
    await enable()
    await enable({ agent: 'claude' })
    await send(['pi-call'])
    await send(['claude-call'], claude)

    now += TRACE_LIMITS.maxAgeDays.default * DAY_MS + 1
    const changes: string[] = []
    await restart(({ project }) => changes.push(project))

    expect(new Set(changes).size).toBe(2)
  })

  it('fails closed to the all-scopes sentinel when a stopped grant is re-enabled', async () => {
    const changes: string[] = []
    service.onGrantChange((change) => changes.push(change.project))
    await enable()
    await service.stopCollecting(ALPHA, 'pi')
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatch(/^fp:/)
    await enable()
    expect(changes).toHaveLength(2)
    expect(changes[1]).toBe('')
  })
})
