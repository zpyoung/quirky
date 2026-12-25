import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { trajectoryKeyDigest } from '../../packages/plugin-sdk/trajectory-fingerprint'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'
import { TraceRecorder } from '../trajectory-capture/trace-recorder'
import { chatTurnTraces } from './chat-turn-trace'
import { observedChatCollection } from './observed-chat-collection'
import {
  TraceObservationService,
  type TraceEnableRequest,
  type TraceSessionCaller
} from './trace-observation-service'
import {
  ALPHA,
  ALPHA_HOLDOUT,
  ALPHA_WORKSPACE,
  TRACE_CATALOG
} from './trace-observation-test-fixture'

const NOTES = 'folder:notes'
let root: string
let service: TraceObservationService
let sequence: number

beforeEach(async () => {
  // The service and the recorder read the same clock, as they do in one process.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 25) })
  sequence = 0
  root = mkdtempSync(join(tmpdir(), 'quirky-observed-chat-'))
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

const enable = (project: string, request: Partial<TraceEnableRequest> = {}) =>
  service.enable({
    project,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays: 14, maxBytes: 1024 * 1024 },
    ...request
  })

const events = async (project: string) => {
  const page = await service.readAsPerson(project, 'pi', { limit: 256 })
  return page.status === 'page' ? page.events : []
}

const recordIn = (
  workspaceId: string,
  workspaceKind: 'folder' | 'git-worktree'
): TraceSessionCaller['record'] => ({
  sessionId: 'session-raw-id',
  provider: 'pi',
  location: { executionHostId: 'local', wslDistro: null, workspaceId, workspaceKind }
})

/** A chat's process, as the harness bridge runs one. */
function chatIn(workspaceId: string, workspaceKind: 'folder' | 'git-worktree', generation = 'one') {
  const record = recordIn(workspaceId, workspaceKind)
  const recorder = new TraceRecorder({
    scope: { host: 'local', workspace: workspaceId, session: record.sessionId, agent: 'pi-bolt' },
    generation,
    producer: 'pi-bolt',
    producerVersion: '1.7.2',
    gate: observedChatCollection({ service: () => service, record: () => record }),
    log: () => {}
  })
  recorder.opened({
    attempt: 'pi-session',
    origin: { kind: 'new' },
    toolCalls: () => [{ callId: 'call', name: 'read', state: 'failed', endedAs: 'interrupted' }],
    turns: () => [{ turnId: 'turn-1', state: 'interrupted' }]
  })
  return recorder
}

function delivery(
  key: string,
  fields: Partial<TrajectoryFact> = {}
): Parameters<TraceRecorder['capture']>[0] {
  sequence += 1
  const fact: TrajectoryFact = {
    name: 'tool-start:call',
    revision: 1,
    sequence,
    observedAt: new Date().toISOString(),
    run: 1,
    branch: 'main',
    actor: 'agent',
    span: 'tool-call',
    parentSpan: null,
    missing: [],
    body: { type: 'tool', phase: 'started', call: 'call', name: 'bash', retryOf: null },
    ...fields
  }
  return { epoch: 'epoch-1', key: trajectoryKeyDigest(key), lost: 0, facts: [fact] }
}

it.each([
  [NOTES, 'folder:notes', 'folder'],
  [ALPHA, ALPHA_WORKSPACE, 'git-worktree']
] as const)('collects a chat of %s only between a grant and its end', async (project, id, kind) => {
  const chat = chatIn(id, kind)
  await expect(chat.collection()).resolves.toBeNull()
  expect(readdirSync(root)).toEqual([])

  await enable(project)
  const { fingerprintKey: key } = (await chat.collection())!
  await expect(chat.capture(delivery(key), async () => 'turn-1')).resolves.toEqual({ lost: 0 })
  const kept = await events(project)
  expect(kept.map(({ type }) => type)).toEqual(['launch', 'tool'])
  expect(kept[0]).toMatchObject({ agent: 'pi-bolt', provenance: { producer: 'pi-bolt' } })
  expect(JSON.stringify(kept)).not.toContain('raw-id')

  await service.stopCollecting(project, 'pi')
  await expect(chat.capture(delivery(key), async () => 'turn-1')).resolves.toBeNull()
  await chat.close()
  expect(await events(project)).toEqual(kept)
})

it('keeps one history when a chat restarts, and another after Observe is turned on again', async () => {
  await enable(ALPHA)
  const first = chatIn(ALPHA_WORKSPACE, 'git-worktree')
  const { fingerprintKey: key } = (await first.collection())!
  await first.capture(delivery(key), async () => 'turn-1')
  await first.close()
  const second = chatIn(ALPHA_WORKSPACE, 'git-worktree', 'two')
  await second.capture(delivery(key), async () => 'turn-1')
  const kept = await events(ALPHA)
  expect(kept.map(({ type }) => type)).toEqual(['launch', 'tool', 'tool', 'settlement', 'launch'])
  expect(new Set(kept.map(({ scope }) => scope.attempt)).size).toBe(1)

  await service.stopCollecting(ALPHA, 'pi')
  await enable(ALPHA)
  expect((await second.collection())!.fingerprintKey).not.toBe(key)
})

it('obeys the holdouts and branches of the grant', async () => {
  await enable(ALPHA, { holdouts: [ALPHA_HOLDOUT] })
  await expect(chatIn(ALPHA_HOLDOUT, 'git-worktree').collection()).resolves.toBeNull()
  await enable(ALPHA, { branches: ['release'] })
  await expect(chatIn(ALPHA_WORKSPACE, 'git-worktree').collection()).resolves.toBeNull()
})

const turnTrace = (turn: { turnId: string; since: number }) =>
  chatTurnTraces({ service: () => service, record: () => recordIn(NOTES, 'folder') })(
    'session-raw-id',
    turn
  )

/** How the harness ends a turn, with what it says it missed of it. */
const turnEnd = (missing: string[] = []): Partial<TrajectoryFact> => ({
  name: 'turn-end',
  span: 'turn',
  missing,
  body: { type: 'settlement', target: 'turn', outcome: 'success' }
})

it('names the events of a turn once it is recorded whole, and none without a grant', async () => {
  const ofTurn = (turnId: string) => turnTrace({ turnId, since: Date.now() })
  const chat = chatIn(NOTES, 'folder')
  const off = { state: 'off', evidence: [] }
  await expect(ofTurn('turn-1')).resolves.toEqual(off)

  await enable(NOTES)
  const { fingerprintKey: key } = (await chat.collection())!
  await chat.capture(delivery(key), async () => 'turn-1')
  await expect(ofTurn('turn-1')).resolves.toEqual({ state: 'incomplete', evidence: [] })
  await chat.close()
  const end = (await events(NOTES)).find(({ type }) => type === 'settlement')
  await expect(ofTurn('turn-1')).resolves.toEqual({ state: 'recorded', evidence: [end?.id] })
  await expect(ofTurn('turn-2')).resolves.toEqual({ state: 'incomplete', evidence: [] })
  await service.erase(NOTES, 'pi')
  await expect(ofTurn('turn-1')).resolves.toEqual({ state: 'incomplete', evidence: [] })

  await service.stopCollecting(NOTES, 'pi')
  await expect(ofTurn('turn-1')).resolves.toEqual(off)
})

it('calls a turn incomplete that began before its collection, though its end is here', async () => {
  await enable(NOTES)
  const chat = chatIn(NOTES, 'folder')
  const { fingerprintKey: key } = (await chat.collection())!
  await chat.capture(delivery(key, turnEnd(['capture_started_late'])), async () => 'turn-1')

  const end = (await events(NOTES)).find(({ type }) => type === 'settlement')
  await expect(turnTrace({ turnId: 'turn-1', since: Date.now() })).resolves.toEqual({
    state: 'incomplete',
    evidence: [end?.id]
  })
})

it('names only events that the limits have left, and calls what lost some incomplete', async () => {
  const limits = { maxAgeDays: 1, maxBytes: 1024 * 1024 }
  await enable(NOTES, { limits })
  const chat = chatIn(NOTES, 'folder')
  const { fingerprintKey: key } = (await chat.collection())!
  const turn = async (turnId: string) => {
    const since = Date.now()
    // The limits also retire an event's ID, so each turn needs names of its own.
    await chat.capture(delivery(key, { name: `tool-start:${turnId}` }), async () => turnId)
    vi.setSystemTime(since + 60_000)
    const end = { ...turnEnd(), name: `turn-end:${turnId}` }
    await chat.capture(delivery(key, end), async () => turnId)
    return { turnId, since }
  }
  const first = await turn('turn-1')
  const read = await turnTrace(first)
  expect(read).toMatchObject({ state: 'recorded', evidence: [expect.any(String)] })

  vi.setSystemTime(first.since + 24 * 60 * 60_000 + 30_000)
  await expect(turnTrace(first)).resolves.toEqual({
    state: 'incomplete',
    evidence: read.evidence
  })
  vi.setSystemTime(Date.now() + 60 * 60_000)
  await expect(turnTrace(first)).resolves.toEqual({
    state: 'incomplete',
    evidence: []
  })
  const second = await turn('turn-2')
  await expect(turnTrace(second)).resolves.toMatchObject({ state: 'recorded' })
})
