// The read side of Pi Durable continuations: committed frames in, sanitized trajectory events
// out, through the same Observe service a live chat uses.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { projectTrajectory, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type {
  TraceCollectionGate,
  TraceCollectionGrant
} from '../trajectory-capture/trace-collection-gate'
import { chatTurnTraces } from '../trace-observation/chat-turn-trace'
import { observedChatCollection } from '../trace-observation/observed-chat-collection'
import type { TraceSessionCaller } from '../trace-observation/trace-observation-service'
import { traceCostReport } from '../trace-observation/trace-cost-report'
import { TraceObservationService } from '../trace-observation/trace-observation-service'
import {
  ALPHA,
  ALPHA_WORKSPACE,
  BETA,
  BETA_WORKSPACE,
  FakeExporter,
  TRACE_CATALOG
} from '../trace-observation/trace-observation-test-fixture'
import { DurableTraceExport, type DurableTraceExportDeps } from './durable-trace-export'
import type { PiDurableModelCallFact } from './durable-model-requests'
import type { PiDurableChatEvent, PiDurableChatFrame } from './durable-worker-protocol'

const AGENT = 'durable-test-agent'
const SECRET = 'marker-secret-value'
let root: string
let service: TraceObservationService
let sessionDir: string
let generation: number

const record: TraceSessionCaller['record'] = {
  sessionId: 'session-raw-id',
  provider: AGENT,
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: ALPHA_WORKSPACE,
    workspaceKind: 'git-worktree'
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 25) })
  generation = 0
  root = mkdtempSync(join(tmpdir(), 'quirky-durable-trace-'))
  sessionDir = join(root, 'session')
  mkdirSync(sessionDir, { recursive: true })
  service = new TraceObservationService({
    directory: join(root, 'observe'),
    hostId: async () => 'host-raw-id',
    consentHost: async () => 'host-raw-id',
    catalog: async () => TRACE_CATALOG
  })
  await service.start()
})

afterEach(() => {
  service.stop()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

async function enable(exportTo: string[] = []) {
  await service.enable({
    project: ALPHA,
    agent: AGENT,
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo,
    limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 }
  })
}

function gate(): TraceCollectionGate {
  return observedChatCollection({ service: () => service, record: () => record })
}

function mappingGate(
  transform: (grant: TraceCollectionGrant) => TraceCollectionGrant | null
): TraceCollectionGate {
  return async (scope) => {
    const grant = await gate()(scope)
    return grant === null ? null : transform(grant)
  }
}

function exporter(
  gateToUse: TraceCollectionGate,
  retryDelayMs = 250,
  maxAttempts = 6,
  callTimeoutMs = 5000,
  overrides: { directory?: string; scope?: DurableTraceExportDeps['scope'] } = {}
) {
  generation += 1
  return new DurableTraceExport({
    gate: gateToUse,
    scope: { host: 'local', workspace: ALPHA_WORKSPACE, session: 'session-raw-id', agent: AGENT },
    directory: sessionDir,
    generation: `generation-${generation}`,
    producer: 'pi-durable',
    producerVersion: '0.1.2',
    origin: generation === 1 ? 'new' : 'resume',
    attempt: 'conversation-1',
    turnIdOf: (run) => `turn-of-${run}`,
    log: () => {},
    retryDelayMs,
    maxAttempts,
    callTimeoutMs,
    ...overrides
  })
}

function frame(cursor: number, events: PiDurableChatEvent[]): PiDurableChatFrame {
  return { type: 'chat', cursor, events }
}

function runEvents(run: number, request: string): PiDurableChatEvent[] {
  return [
    { kind: 'run', run, requests: [request] },
    { kind: 'answer', answer: 41, text: `answer mentioning ${SECRET}`, done: true }
  ]
}

function toolDone(tool: number, name: string, failed = false): PiDurableChatEvent {
  return {
    kind: 'tool',
    tool,
    name,
    input: { command: SECRET },
    state: failed ? 'failed' : 'completed',
    output: SECRET
  }
}

async function tick() {
  for (let at = 0; 10 > at; at += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

async function stored() {
  const page = await service.readAsPerson(ALPHA, AGENT, { limit: 256 })
  return page.status === 'page' ? page.events : []
}

async function betaStored() {
  const page = await service.readAsPerson(BETA, AGENT, { limit: 256 })
  return page.status === 'page' ? page.events : []
}

async function flush(adapter: DurableTraceExport, cursor: number) {
  adapter.observe(frame(cursor, []))
  await adapter.settledThrough(cursor)
}

function betaExporter(betaDir: string) {
  return exporter(
    observedChatCollection({
      service: () => service,
      record: () => ({
        ...record,
        location: { ...record.location, workspaceId: BETA_WORKSPACE }
      })
    }),
    250,
    6,
    5000,
    {
      directory: betaDir,
      scope: { host: 'local', workspace: BETA_WORKSPACE, session: 'session-raw-id', agent: AGENT }
    }
  )
}

function turnCall(
  attempt: string,
  micros: number | null,
  uncertain: boolean
): PiDurableModelCallFact {
  return {
    attempt,
    provider: 'anthropic',
    model: 'claude-opus',
    kind: 'turn',
    requests: ['req-1'],
    end: 'answered',
    servedModel: 'claude-opus',
    spendRefused: false,
    spent: {
      state: uncertain ? 'uncertain' : 'settled',
      settledMicros: micros,
      costKind: 'priced',
      usage: uncertain
        ? { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null }
        : { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }
    }
  }
}

function hangingGate() {
  const hang = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const base = gate()
  const wrapped: TraceCollectionGate = async (scope) => {
    const grant = await base(scope)
    if (grant === null) {
      return null
    }
    return {
      ...grant,
      accept: async (events) => {
        entered.resolve(undefined)
        await hang.promise
        return grant.accept(events)
      }
    }
  }
  return { wrapped, entered: entered.promise, release: () => hang.resolve(undefined) }
}

it('exports committed runs, tools and settlements, and nothing sensitive', async () => {
  await enable()
  const adapter = exporter(gate())
  const first = frame(3, [
    ...runEvents(5, 'req-1'),
    { kind: 'tool', tool: 12, name: 'read', input: null, state: 'running' },
    toolDone(12, 'read'),
    toolDone(13, 'bash', true)
  ])
  adapter.observe(first)
  adapter.observe(first)
  adapter.observe(
    frame(4, [
      { kind: 'answer', answer: 41, text: 'partial live text', done: false },
      { kind: 'run-ended', run: 5, reason: null }
    ])
  )
  await adapter.settledThrough(4)
  const events = await stored()
  expect(events.map((event) => event.type)).toEqual(['launch', 'tool', 'tool', 'settlement'])
  expect(events[1]).toMatchObject({ outcome: 'success', coverage: { missing: ['tool_start'] } })
  expect(events[2]).toMatchObject({ outcome: 'failure' })
  expect(events[3]).toMatchObject({ target: 'turn', outcome: 'success' })
  const text = JSON.stringify(events)
  expect(text).not.toContain(SECRET)
  expect(text).not.toContain('session-raw-id')
  expect(text).not.toContain('req-1')
  expect(text).not.toContain('partial live text')
  const graph = projectTrajectory(events)
  expect(graph.attempts).toHaveLength(1)
  expect(graph.attempts[0]?.outcome).toEqual({ unknown: 'missing_settlement' })
  expect(graph.attempts[0]?.nodes.filter((node) => node.type === 'tool')).toHaveLength(2)
  expect(graph.attempts[0]?.nodes.find((node) => node.type === 'settlement')?.outcome).toBe(
    'success'
  )
  adapter.close()
})

it('settles without storing when collection is off', async () => {
  const adapter = exporter(gate())
  adapter.observe(frame(3, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(3)
  expect(existsSync(join(root, 'observe'))).toBe(false)
  adapter.close()
})

it('replays after a restart mid-export without counting twice', async () => {
  await enable()
  const held = hangingGate()
  const first = exporter(held.wrapped)
  const committed = frame(3, [
    ...runEvents(5, 'req-1'),
    toolDone(12, 'read'),
    { kind: 'run-ended', run: 5, reason: null }
  ])
  first.observe(committed)
  await held.entered
  first.close()
  const second = exporter(gate())
  second.observe(committed)
  await second.settledThrough(3)
  held.release()
  await tick()
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'settlement')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'usage')).toHaveLength(0)
  expect(
    projectTrajectory(events).attempts[0]?.nodes.filter((node) => node.type === 'tool')
  ).toHaveLength(1)
  second.close()
})

it('replays committed frames once across duplicate delivery and a restart', async () => {
  await enable()
  const committed = frame(4, [
    ...runEvents(7, 'req-1'),
    toolDone(21, 'edit'),
    { kind: 'run-ended', run: 7, reason: null }
  ])
  const first = exporter(gate())
  first.observe(committed)
  first.observe(committed)
  await first.settledThrough(4)
  first.close()
  const second = exporter(gate())
  second.observe(committed)
  await second.settledThrough(4)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'settlement')).toHaveLength(1)
  expect(JSON.stringify(events)).not.toContain(SECRET)
  expect(
    projectTrajectory(events).attempts[0]?.nodes.filter((node) => node.type === 'tool')
  ).toHaveLength(1)
  second.close()
})

it('marks a turn whose start it never saw and leaves a missing terminal open', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, [{ kind: 'run-ended', run: 9, reason: null }]))
  adapter.observe(frame(2, [...runEvents(10, 'req-2'), toolDone(12, 'read')]))
  await adapter.settledThrough(2)
  adapter.close()
  const events = await stored()
  const settlements = events.filter((event) => event.type === 'settlement')
  expect(settlements).toHaveLength(1)
  expect(settlements[0]?.coverage.missing).toContain('capture_started_late')
  const graph = projectTrajectory(events)
  expect(graph.attempts[0]?.outcome).toEqual({ unknown: 'missing_settlement' })
  expect(graph.attempts[0]?.nodes.filter((node) => node.type === 'tool')).toHaveLength(1)
})

it('stores an uncertain call with no cost until the ledger settles it', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, runEvents(5, 'req-1')))
  adapter.modelCall(turnCall('attempt-1', null, true))
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const events = await stored()
  const usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ unknown: 'cost_not_reported' })
  expect(usage[0]?.tokens.output).toEqual({ unknown: 'tokens_not_reported' })
  expect(usage[0]?.coverage.missing).toContain('cost_not_reported')
  adapter.close()
})

it('coalesces a saturated queue and still settles the newest frame', async () => {
  await enable()
  const held = hangingGate()
  const adapter = exporter(held.wrapped)
  for (let at = 1; 7 > at; at += 1) {
    adapter.observe(frame(at, [...runEvents(5, 'req-1'), toolDone(10 + at, 'read')]))
  }
  await held.entered
  held.release()
  await adapter.settledThrough(6)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(3)
  expect(events.some((event) => event.coverage.missing.includes('queue_dropped'))).toBe(true)
  adapter.close()
})

it('retries a throwing gate on the last frame instead of hanging', async () => {
  await enable()
  let failures = 2
  const base = gate()
  const flaky: TraceCollectionGate = async (scope) => {
    const grant = await base(scope)
    if (grant === null) {
      return null
    }
    return {
      ...grant,
      accept: async (events) => {
        if (failures > 0) {
          failures -= 1
          throw new Error('storage down')
        }
        return grant.accept(events)
      }
    }
  }
  const adapter = exporter(flaky, 5, 5)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(1)
  expect(await stored()).toHaveLength(2)
  adapter.close()
})

it('settles a frame as an explicit gap when the gate keeps failing', async () => {
  await enable()
  let failing = true
  const base = gate()
  const gateToUse: TraceCollectionGate = async (scope) => {
    const grant = await base(scope)
    if (grant === null) {
      return null
    }
    return {
      ...grant,
      accept: async (events) => {
        if (failing) {
          throw new Error('storage down')
        }
        return grant.accept(events)
      }
    }
  }
  const adapter = exporter(gateToUse, 1, 3)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(1)
  expect(await stored()).toEqual([])
  failing = false
  adapter.observe(frame(2, [toolDone(13, 'read'), { kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(1)
  expect(events[0]?.coverage.missing).toContain('queue_dropped')
  adapter.close()
})

it('marks a turn that only ever showed uncommitted activity', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(
    frame(1, [
      ...runEvents(5, 'req-1'),
      { kind: 'tool', tool: 12, name: 'read', input: null, state: 'running' },
      { kind: 'answer', answer: 41, text: 'partial', done: false },
      { kind: 'retry', attempt: 2 }
    ])
  )
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(0)
  const settlement = events.find((event) => event.type === 'settlement')
  expect(settlement?.coverage.missing).toContain('uncommitted_activity')
  adapter.close()
})

it('settles a frame whose gate never answers, and a late completion keeps one copy', async () => {
  await enable()
  const held = hangingGate()
  const adapter = exporter(held.wrapped, 1, 2, 20)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(1)
  expect(await stored()).toEqual([])
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  held.release()
  await vi.waitFor(async () => {
    expect((await stored()).filter((event) => event.type === 'tool')).toHaveLength(1)
  })
  const cursor: { cursor?: unknown; gap?: unknown } = JSON.parse(
    readFileSync(join(sessionDir, 'trace-export-cursor.json'), 'utf8')
  )
  expect(cursor.cursor).toBe(2)
  expect((await stored()).filter((event) => event.type === 'settlement')).toHaveLength(1)
  adapter.close()
})

it('marks a durable gap when Observe refuses a batch', async () => {
  await enable()
  let refusing = true
  const gateToUse = mappingGate((grant) => ({
    ...grant,
    accept: async (events) =>
      refusing
        ? [{ status: 'rejected', id: 'held', reason: 'malformed_event' }]
        : grant.accept(events)
  }))
  const adapter = exporter(gateToUse)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(1)
  refusing = false
  adapter.observe(frame(2, [toolDone(13, 'read'), { kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(1)
  expect(events[0]?.coverage.missing).toContain('queue_dropped')
  const cursor: { cursor?: unknown; gap?: unknown } = JSON.parse(
    readFileSync(join(sessionDir, 'trace-export-cursor.json'), 'utf8')
  )
  expect(cursor).toEqual({ cursor: 2, gap: 0 })
  adapter.close()
})

it('keeps a child that ends before its parent turn settles', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), ...runEvents(6, 'req-2')]))
  adapter.modelCall({
    ...turnCall('child-1', 700, false),
    kind: 'delegate',
    requests: ['req-2']
  })
  adapter.observe(
    frame(2, [
      { kind: 'run-ended', run: 5, reason: null },
      { kind: 'run-ended', run: 6, reason: null }
    ])
  )
  await adapter.settledThrough(2)
  const events = await stored()
  expect(events.filter((event) => event.type === 'child')).toHaveLength(2)
  expect(events.filter((event) => event.type === 'usage')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'settlement')).toHaveLength(2)
  const graph = projectTrajectory(events)
  expect(graph.attempts[0]?.nodes.find((node) => node.type === 'child')?.outcome).toBe('success')
  adapter.close()
})

it('keeps the approved local trace while an exporter is down', async () => {
  const store = new FakeExporter(join(root, 'exporter.json'))
  service.connectStore(store)
  await enable(['fake.exporter'])
  store.offline = true
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await adapter.settledThrough(1)
  expect(await stored()).toHaveLength(2)
  expect(store.read().exported).toEqual([])
  adapter.close()
})

it('does not restore erased history from a delivery that was in flight', async () => {
  await enable()
  const held = hangingGate()
  const adapter = exporter(held.wrapped)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await held.entered
  await service.erase(ALPHA, AGENT)
  held.release()
  await adapter.settledThrough(1)
  expect(await stored()).toEqual([])
  adapter.close()
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 25, 0, 5)))
  const again = exporter(gate())
  again.observe(frame(50, [...runEvents(7, 'req-7'), toolDone(21, 'read')]))
  await again.settledThrough(50)
  const events = await stored()
  expect(events.map((event) => event.type)).toEqual(['launch', 'tool'])
  expect(JSON.stringify(events)).not.toContain(SECRET)
  again.close()
})

it('replays out-of-order children, repeated delivery and a restart mid-export with one outcome each', async () => {
  await enable()
  const first = exporter(gate())
  const opening = frame(1, [
    ...runEvents(5, 'req-1'),
    ...runEvents(6, 'req-2'),
    toolDone(12, 'read')
  ])
  first.observe(opening)
  first.observe(opening)
  first.modelCall({
    ...turnCall('child-1', 700, false),
    kind: 'delegate',
    requests: ['req-2']
  })
  const closing = frame(2, [{ kind: 'run-ended', run: 6, reason: null }])
  first.observe(closing)
  await first.settledThrough(2)
  first.close()
  const second = exporter(gate())
  second.observe(opening)
  second.observe(closing)
  await second.settledThrough(2)
  const events = await stored()
  expect(events.filter((event) => event.type === 'tool')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'usage')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'settlement')).toHaveLength(1)
  expect(events.filter((event) => event.type === 'child')).toHaveLength(2)
  expect(JSON.stringify(events)).not.toContain(SECRET)
  const graph = projectTrajectory(events)
  expect(graph.attempts.map((attempt) => attempt.outcome)).toContainEqual({
    unknown: 'missing_settlement'
  })
  second.close()
})

it('erasing one project clears only its exported local records', async () => {
  await enable()
  await service.enable({
    project: BETA,
    agent: AGENT,
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 }
  })
  const alpha = exporter(gate())
  alpha.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  await alpha.settledThrough(1)
  alpha.close()
  const betaDir = join(root, 'beta-session')
  mkdirSync(betaDir, { recursive: true })
  const beta = betaExporter(betaDir)
  beta.observe(frame(1, [...runEvents(7, 'req-7'), toolDone(21, 'read')]))
  await beta.settledThrough(1)
  beta.close()
  expect(await stored()).not.toHaveLength(0)
  expect(await betaStored()).not.toHaveLength(0)
  await service.erase(ALPHA, AGENT)
  expect(await stored()).toEqual([])
  expect(await betaStored()).not.toHaveLength(0)
  expect(existsSync(join(sessionDir, 'trace-export-cursor.json'))).toBe(true)
})

it('settles a truly delayed cost revision once, despite repeated and stale receipts', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  adapter.modelCall(turnCall('attempt-1', null, true))
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  let events = await stored()
  let usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ unknown: 'cost_not_reported' })
  expect(usage[0]?.tokens.output).toEqual({ unknown: 'tokens_not_reported' })
  expect(usage[0]?.coverage.missing).toContain('cost_not_reported')
  adapter.modelCall(turnCall('attempt-1', null, true))
  await flush(adapter, 3)
  expect((await stored()).filter((event) => event.type === 'usage')).toHaveLength(1)
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 25, 0, 30)))
  adapter.modelCall(turnCall('attempt-1', 700, false))
  adapter.modelCall(turnCall('attempt-1', 700, false))
  adapter.modelCall(turnCall('attempt-1', null, true))
  await flush(adapter, 4)
  events = await stored()
  usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  expect(usage[0]?.tokens.input).toBe(100)
  expect(usage[0]?.tokens.output).toBe(10)
  expect(usage[0]?.coverage.missing).toEqual([])
  expect(JSON.stringify(events)).not.toContain(SECRET)
  expect(events.map((event) => event.source.sequence)).toEqual([1, 2, 4, 6])
  const page = await service.readAsPerson(ALPHA, AGENT, { limit: 256 })
  expect(page.status).toBe('page')
  if (page.status === 'page') {
    expect(page.coverage.missing).toBe(0)
  }
  const report = traceCostReport(events)
  expect(report.total.requests).toBe(1)
  expect(report.total.prices[0]?.requests).toBe(1)
  expect(report.total.tokens.output.tokens).toBe(10)
  const graph = projectTrajectory(events)
  expect(graph.attempts[0]?.nodes.filter((node) => node.type === 'usage')).toHaveLength(1)
  adapter.close()
})

it('settles a delayed cost revision after an exporter restart, without counting twice', async () => {
  await enable()
  const first = exporter(gate())
  first.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  first.modelCall(turnCall('attempt-1', null, true))
  first.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await first.settledThrough(2)
  first.close()
  const savedCursor: { cursor?: unknown; usage?: unknown } = JSON.parse(
    readFileSync(join(sessionDir, 'trace-export-cursor.json'), 'utf8')
  )
  expect(savedCursor.cursor).toBe(2)
  expect(Object.keys(savedCursor).sort()).toEqual(['cursor', 'gap'])
  expect(JSON.stringify(savedCursor)).not.toContain('attempt-1')
  expect(JSON.stringify(savedCursor)).not.toContain('claude-opus')
  const second = exporter(gate())
  second.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  second.observe(frame(3, runEvents(5, 'req-1')))
  second.modelCall(turnCall('attempt-1', null, true))
  second.modelCall(turnCall('attempt-1', 700, false))
  second.modelCall(turnCall('attempt-1', 700, false))
  await flush(second, 4)
  second.close()
  let events = await stored()
  let usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  expect(usage[0]?.coverage.missing).toEqual([])
  const third = exporter(gate())
  third.observe(frame(5, runEvents(5, 'req-1')))
  third.modelCall(turnCall('attempt-1', 700, false))
  await flush(third, 6)
  third.close()
  events = await stored()
  usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  const report = traceCostReport(events)
  expect(report.total.requests).toBe(1)
  expect(report.total.prices[0]?.requests).toBe(1)
  expect(
    projectTrajectory(events).attempts[0]?.nodes.filter((node) => node.type === 'usage')
  ).toHaveLength(1)
})

it('drops live-only updates and records the committed gap it cannot reconstruct', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, [toolDone(12, 'read')]))
  adapter.observe(
    frame(2, [
      { kind: 'answer', answer: 41, text: `live partial ${SECRET}`, done: false },
      { kind: 'tool', tool: 99, name: 'read', input: null, state: 'running' },
      { kind: 'retry', attempt: 2 }
    ])
  )
  adapter.observe(
    frame(3, [toolDone(13, 'bash', true), { kind: 'run-ended', run: 5, reason: null }])
  )
  await adapter.settledThrough(3)
  const events = await stored()
  expect(events.map((event) => event.type)).toEqual(['launch', 'tool', 'tool', 'settlement'])
  expect(events.map((event) => event.source.sequence)).toEqual([1, 2, 3, 4])
  expect(events[1]?.coverage.missing).toContain('turn_not_known')
  expect(events[1]?.coverage.missing).toContain('tool_start')
  expect(events[3]?.coverage.missing).toContain('capture_started_late')
  const text = JSON.stringify(events)
  expect(text).not.toContain(SECRET)
  expect(text).not.toContain('live partial')
  const graph = projectTrajectory(events)
  expect(graph.attempts).toHaveLength(1)
  expect(graph.attempts[0]?.outcome).toEqual({ unknown: 'missing_settlement' })
  expect(graph.attempts[0]?.nodes.filter((node) => node.type === 'tool')).toHaveLength(2)
  expect(graph.attempts[0]?.gaps.map((gap) => gap.reason)).toContain('turn_not_known')
  expect(graph.attempts[0]?.gaps.map((gap) => gap.reason)).toContain('partial_coverage')
  adapter.close()
})

it('keeps a delayed cost revision in the local trace while the exporter is down', async () => {
  const store = new FakeExporter(join(root, 'exporter.json'))
  service.connectStore(store)
  await enable(['fake.exporter'])
  store.offline = true
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  adapter.modelCall(turnCall('attempt-1', null, true))
  adapter.modelCall(turnCall('attempt-1', 700, false))
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const events = await stored()
  const usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  expect(store.read().exported).toEqual([])
  adapter.close()
})

it('does not restore an erased project from a late cost receipt, and leaves the other project settled', async () => {
  await enable()
  await service.enable({
    project: BETA,
    agent: AGENT,
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 }
  })
  const alpha = exporter(gate())
  alpha.observe(frame(1, runEvents(5, 'req-1')))
  alpha.modelCall(turnCall('attempt-1', null, true))
  alpha.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await alpha.settledThrough(2)
  alpha.close()
  const betaDir = join(root, 'beta-session')
  mkdirSync(betaDir, { recursive: true })
  const beta = betaExporter(betaDir)
  beta.observe(frame(1, runEvents(7, 'req-7')))
  beta.modelCall({ ...turnCall('attempt-b', null, true), requests: ['req-7'] })
  beta.modelCall({ ...turnCall('attempt-b', 700, false), requests: ['req-7'] })
  beta.observe(frame(2, [{ kind: 'run-ended', run: 7, reason: null }]))
  await beta.settledThrough(2)
  beta.close()
  const betaUsage = (await betaStored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(betaUsage).toHaveLength(1)
  expect(betaUsage[0]?.revision).toBe(2)
  expect(betaUsage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  await service.erase(ALPHA, AGENT)
  expect(await stored()).toEqual([])
  const lateAlpha = exporter(gate())
  lateAlpha.observe(frame(3, runEvents(5, 'req-1')))
  lateAlpha.modelCall(turnCall('attempt-1', 700, false))
  await flush(lateAlpha, 4)
  await tick()
  expect(await stored()).toEqual([])
  const betaAfter = (await betaStored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(betaAfter).toHaveLength(1)
  expect(betaAfter[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  lateAlpha.close()
})

it('offers a receipt made while collection was off again as new once collection is on', async () => {
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  adapter.modelCall(turnCall('attempt-1', null, true))
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  expect(existsSync(join(root, 'observe'))).toBe(false)
  const offCursor = readFileSync(join(sessionDir, 'trace-export-cursor.json'), 'utf8')
  expect(offCursor).not.toContain('attempt-1')
  expect(offCursor).not.toContain('claude-opus')
  await enable()
  adapter.modelCall(turnCall('attempt-1', null, true))
  await flush(adapter, 3)
  let usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ unknown: 'cost_not_reported' })
  expect(usage[0]?.coverage.missing).toContain('cost_not_reported')
  adapter.modelCall(turnCall('attempt-1', 700, false))
  await flush(adapter, 4)
  usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  adapter.close()
})

it('stores a receipt again after the store refused its first delivery', async () => {
  await enable()
  let refusing = true
  const gateToUse = mappingGate((grant) => ({
    ...grant,
    accept: async (events) =>
      refusing
        ? [{ status: 'rejected', id: 'held', reason: 'malformed_event' }]
        : grant.accept(events)
  }))
  const adapter = exporter(gateToUse)
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(12, 'read')]))
  adapter.modelCall(turnCall('attempt-1', null, true))
  await flush(adapter, 2)
  expect(await stored()).toEqual([])
  refusing = false
  adapter.modelCall(turnCall('attempt-1', null, true))
  await flush(adapter, 3)
  let events = await stored()
  let usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ unknown: 'cost_not_reported' })
  expect(events.some((event) => event.coverage.missing.includes('queue_dropped'))).toBe(true)
  adapter.modelCall(turnCall('attempt-1', 700, false))
  await flush(adapter, 4)
  events = await stored()
  usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  expect(usage[0]?.coverage.missing).toEqual([])
  adapter.close()
})

it('keeps a late correction out of the call order that follows it', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, runEvents(5, 'req-1')))
  adapter.modelCall({ ...turnCall('attempt-a', null, true), end: 'cut' })
  await flush(adapter, 2)
  adapter.modelCall({ ...turnCall('attempt-b', 700, false), end: 'cut' })
  await flush(adapter, 3)
  adapter.modelCall({ ...turnCall('attempt-a', 700, false), end: 'cut' })
  await flush(adapter, 4)
  adapter.modelCall(turnCall('attempt-c', 700, false))
  await flush(adapter, 5)
  const events = await stored()
  const usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(3)
  expect(usage.filter((event) => event.retryOf === null)).toHaveLength(1)
  const nodes =
    projectTrajectory(events).attempts[0]?.nodes.filter((node) => node.type === 'usage') ?? []
  expect(nodes).toHaveLength(3)
  const first = nodes.find((node) => typeof node.retryOf !== 'string')
  expect(first).toBeDefined()
  const second = nodes.find((node) => node.retryOf === first?.id)
  expect(second).toBeDefined()
  const third = nodes.find((node) => node.retryOf === second?.id)
  expect(third).toBeDefined()
  adapter.close()
})

it('does not commit call order for a permanently failed delivery, then offers it again as new', async () => {
  await enable()
  let failing = false
  const gateToUse = mappingGate((grant) => ({
    ...grant,
    accept: async (events) => {
      if (failing) {
        throw new Error('storage down')
      }
      return grant.accept(events)
    }
  }))
  const adapter = exporter(gateToUse, 1, 3)
  adapter.observe(frame(1, runEvents(5, 'req-1')))
  adapter.modelCall({ ...turnCall('attempt-p', null, true), end: 'cut' })
  await flush(adapter, 2)
  failing = true
  adapter.modelCall(turnCall('attempt-a', null, true))
  await flush(adapter, 3)
  failing = false
  adapter.modelCall(turnCall('attempt-b', 700, false))
  await flush(adapter, 4)
  let usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(2)
  const predecessor = usage.find((event) => event.retryOf === null)
  const linked = usage.find((event) => event.retryOf !== null)
  expect(predecessor?.revision).toBe(1)
  expect(linked?.revision).toBe(2)
  expect(linked?.coverage.missing).toContain('queue_dropped')
  adapter.modelCall(turnCall('attempt-a', 700, false))
  await flush(adapter, 5)
  usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(3)
  expect(usage.filter((event) => event.retryOf === null)).toHaveLength(2)
  expect(usage.filter((event) => 'micros' in event.cost)).toHaveLength(2)
  adapter.close()
})

it('does not regress an older revision-1 settled row when an uncertain snapshot repeats', async () => {
  await enable()
  const olderGate = mappingGate((grant) => ({
    ...grant,
    accept: (events) => grant.accept(events.map((event) => ({ ...event, revision: 1 })))
  }))
  const older = exporter(olderGate)
  older.observe(frame(1, runEvents(5, 'req-1')))
  older.modelCall(turnCall('attempt-1', 700, false))
  await flush(older, 2)
  older.close()
  let usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  const current = exporter(gate())
  current.observe(frame(3, runEvents(5, 'req-1')))
  current.modelCall(turnCall('attempt-1', null, true))
  await flush(current, 4)
  usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(1)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  current.modelCall(turnCall('attempt-1', 700, false))
  await flush(current, 5)
  usage = (await stored()).flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(1)
  expect(usage[0]?.revision).toBe(2)
  expect(usage[0]?.cost).toEqual({ currency: 'USD', micros: '700', quality: 'estimated' })
  current.close()
})

it('does not commit call order for a thrown call whose retry meets collection off', async () => {
  await enable()
  let gateCalls = 0
  const gateToUse = mappingGate((grant) => {
    gateCalls += 1
    const callNo = gateCalls
    if (callNo === 4) {
      return null
    }
    return {
      ...grant,
      accept: async (events) => {
        if (callNo === 3) {
          throw new Error('storage down')
        }
        return grant.accept(events)
      }
    }
  })
  const adapter = exporter(gateToUse, 1, 6)
  adapter.observe(frame(1, runEvents(5, 'req-1')))
  adapter.modelCall({ ...turnCall('attempt-a', null, true), end: 'cut' })
  await flush(adapter, 2)
  adapter.modelCall(turnCall('attempt-b', 700, false))
  await flush(adapter, 3)
  adapter.modelCall(turnCall('attempt-c', 700, false))
  await flush(adapter, 4)
  const events = await stored()
  const usage = events.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(usage).toHaveLength(2)
  const nodes =
    projectTrajectory(events).attempts[0]?.nodes.filter((node) => node.type === 'usage') ?? []
  expect(nodes).toHaveLength(2)
  const first = nodes.find((node) => typeof node.retryOf !== 'string')
  expect(first).toBeDefined()
  expect(nodes.find((node) => node.retryOf === first?.id)).toBeDefined()
  adapter.close()
})

it('seals retryOf with the same token as the predecessor inference, preserving null', async () => {
  await enable()
  const captured: TrajectoryEvent[] = []
  const capturing = mappingGate((grant) => ({
    ...grant,
    accept: async (events) => {
      captured.push(...events)
      return grant.accept(events)
    }
  }))
  const adapter = exporter(capturing)
  adapter.observe(frame(1, runEvents(5, 'req-1')))
  adapter.modelCall({ ...turnCall('attempt-a', null, true), end: 'cut' })
  await flush(adapter, 2)
  adapter.modelCall(turnCall('attempt-b', 700, false))
  await flush(adapter, 3)
  const sealed = captured.flatMap((event) => (event.type === 'usage' ? [event] : []))
  expect(sealed).toHaveLength(2)
  expect(sealed[0]?.retryOf).toBeNull()
  expect(sealed[1]?.retryOf).toBe(sealed[0]?.inference)
  adapter.close()
})

it('files a run under the turn the chat shows it as', async () => {
  await enable()
  const adapter = exporter(gate())
  adapter.observe(frame(1, [...runEvents(5, 'req-1'), toolDone(13, 'bash', true)]))
  adapter.observe(frame(2, [{ kind: 'run-ended', run: 5, reason: null }]))
  await adapter.settledThrough(2)
  const readTrace = chatTurnTraces({ service: () => service, record: () => record })
  const trace = await readTrace(record.sessionId, {
    turnId: 'turn-of-5',
    since: Date.now()
  })
  expect(trace.state).toBe('recorded')
  expect(trace.evidence).toHaveLength(2)
  adapter.close()
})
