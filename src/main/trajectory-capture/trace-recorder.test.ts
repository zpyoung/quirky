import { describe, expect, it, vi } from 'vitest'
import {
  createMemoryTrajectory,
  projectTrajectory,
  type TrajectoryEvent,
  type TrajectoryOrigin
} from '../../packages/plugin-sdk/trajectory'
import {
  trajectoryCallDigest,
  trajectoryKeyDigest
} from '../../packages/plugin-sdk/trajectory-fingerprint'
import { TRAJECTORY_SCENARIOS } from '../../packages/plugin-sdk/trajectory-fixtures'
import type { TrajectoryFact } from '../../shared/harness-bridge/trajectory-module-contract'
import type { TraceCollectionGrant } from './trace-collection-gate'
import type { JournaledToolCall } from './trace-open-calls'
import type { JournaledTurn } from './trace-open-turns'
import { TraceRecorder, TraceRecorderBusyError, type TraceOrigin } from './trace-recorder'

const KEY = 'a-project-key-of-at-least-32-characters'
const TURN = 'turn-1'
const turnOf = async () => TURN

function granting(change: Partial<TraceCollectionGrant> = {}) {
  const memory = createMemoryTrajectory()
  const grant: TraceCollectionGrant = {
    scope: { project: 'project-1', host: 'local', session: 'chat-1' },
    fingerprintKey: KEY,
    accept: memory.accept,
    ...change
  }
  const state: { grant: TraceCollectionGrant | null } = { grant }
  const events = async (project = 'project-1') => {
    const page = await memory.history.read({ project, host: 'local', limit: 256 })
    return page.status === 'page' ? page.events : []
  }
  return { state, memory, events, gate: () => state.grant }
}

function recorder(
  gate: () => TraceCollectionGrant | null,
  {
    generation = 'process-1',
    attempt = 'pi-1',
    origin = { kind: 'new' },
    calls = [],
    turns = []
  }: {
    generation?: string
    attempt?: string
    origin?: TraceOrigin
    calls?: JournaledToolCall[]
    turns?: JournaledTurn[]
  } = {}
) {
  const recording = new TraceRecorder({
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', agent: 'pi-bolt' },
    generation,
    producer: 'pi-bolt',
    producerVersion: '1.5.0',
    gate,
    log: () => {}
  })
  recording.opened({ attempt, origin, toolCalls: () => calls, turns: () => turns })
  return recording
}

const stored = (callId: string, end: Omit<JournaledToolCall, 'callId' | 'name'>) => ({
  callId,
  name: 'bash',
  ...end
})
const OUTPUT = { head: 'exit 1', byteLength: 6, digest: '0'.repeat(64), truncated: false }
const callOf = (id: string) => `request-1.${trajectoryCallDigest(KEY, id)}`

let sequence = 0
function fact(change: Partial<TrajectoryFact> & Pick<TrajectoryFact, 'name' | 'body'>) {
  sequence += 1
  return {
    revision: 1,
    sequence,
    observedAt: '2026-01-02T03:04:05.000Z',
    run: 1,
    branch: 'main',
    actor: 'agent' as const,
    span: change.name,
    parentSpan: null,
    missing: [],
    ...change
  }
}

const started = (id: string) =>
  fact({
    name: `tool-start:${callOf(id)}`,
    span: `tool-${callOf(id)}`,
    body: { type: 'tool', phase: 'started', call: callOf(id), name: 'bash', retryOf: null }
  })
const ended = (id: string, outcome = 'success') =>
  fact({
    name: `tool-end:${callOf(id)}`,
    span: `tool-${callOf(id)}`,
    body: { type: 'tool', phase: 'ended', call: callOf(id), name: 'bash', outcome, durationMs: 5 }
  })
const settled = () =>
  fact({
    name: 'settlement:entry-1',
    body: { type: 'settlement', target: 'turn', outcome: 'success' }
  })
const KEY_DIGEST = trajectoryKeyDigest(KEY)
const batch = (...facts: TrajectoryFact[]) => ({
  epoch: 'epoch-1',
  key: KEY_DIGEST,
  lost: 0,
  facts
})

const outcomes = (events: readonly TrajectoryEvent[]) =>
  projectTrajectory(events).attempts.flatMap(({ nodes }) =>
    nodes.flatMap(({ type, outcome }) => (type === 'tool' ? [outcome] : []))
  )

/** A recorded process of a fixture: its launch, then what its harness would have reported. */
function processesOf(deliveries: readonly TrajectoryEvent[]) {
  const processes: { attempt: string; origin: TrajectoryOrigin; events: TrajectoryEvent[] }[] = []
  for (const event of deliveries) {
    if (event.type === 'launch') {
      processes.push({ attempt: event.scope.attempt, origin: event.origin, events: [] })
    } else {
      processes.at(-1)?.events.push(event)
    }
  }
  return processes
}

function factOf(event: TrajectoryEvent, run: number): TrajectoryFact {
  const { id, revision, source, observedAt, scope, actor, span, parentSpan, coverage } = event
  const { version: _version, provenance: _provenance, snapshot: _snapshot, ...rest } = event
  const envelope = ['id', 'revision', 'source', 'observedAt', 'scope', 'actor', 'span']
  const body = Object.fromEntries(
    Object.entries(rest).filter(([name]) => ![...envelope, 'parentSpan', 'coverage'].includes(name))
  )
  if (typeof source.sequence !== 'number' || typeof observedAt !== 'string' || !scope.branch) {
    throw new Error('the fixture leaves this open')
  }
  return {
    name: id,
    revision,
    sequence: source.sequence,
    observedAt,
    run,
    branch: scope.branch,
    actor: actor.kind === 'agent' ? 'agent' : 'unknown',
    span,
    parentSpan,
    missing: coverage.missing,
    body
  }
}

describe('while nothing may be collected', () => {
  it('reads no fact, asks for no turn and hands out no key', async () => {
    const closed = recorder(() => null)
    const turns = vi.fn(turnOf)
    await expect(closed.collection()).resolves.toBeNull()
    await expect(closed.capture(batch(started('call-1')), turns)).resolves.toBeNull()
    expect(turns).not.toHaveBeenCalled()
  })
})

describe('the shared trajectory fixtures', () => {
  // The other two hold task, check and recovery events, which no harness fact can be.
  it.each(TRAJECTORY_SCENARIOS.slice(0, 3))('keep their graph: $name', async (scenario) => {
    const { gate, events } = granting()
    const runs = new Map(['turn-1', 'turn-2'].map((turn, index) => [index + 1, turn]))
    for (const [index, { attempt, origin, events: seen }] of processesOf(
      scenario.deliveries
    ).entries()) {
      const recording = recorder(gate, {
        generation: `process-${index}`,
        attempt,
        origin:
          'parent' in origin
            ? { kind: 'fork', parentAttempt: origin.parent.attempt }
            : { kind: origin.kind }
      })
      for (const event of seen) {
        const run = event.scope.turn === 'turn-2' ? 2 : 1
        await recording.capture(
          { epoch: `epoch-${index}`, key: KEY_DIGEST, lost: 0, facts: [factOf(event, run)] },
          async (number) => runs.get(number)
        )
      }
    }
    const shape = (graph: ReturnType<typeof projectTrajectory>) =>
      graph.attempts.map(({ attempt, outcome, nodes }) => ({
        attempt,
        outcome,
        nodes: nodes
          .filter(({ type }) => type !== 'launch')
          .map(({ id, parent, retryOf, outcome: ending, charge }) => ({
            id,
            parent,
            retryOf,
            ending,
            charge
          }))
      }))
    expect(shape(projectTrajectory(await events()))).toEqual(shape(scenario.graph))
  })
})

describe('a delivery', () => {
  it('keeps its identity when it comes again, from a new process too', async () => {
    const { gate, events, memory } = granting()
    const facts = [started('call-1'), ended('call-1'), settled()]
    await recorder(gate).capture(batch(...facts), turnOf)
    const before = (await events()).map(({ id }) => id)
    await recorder(gate, { generation: 'process-2', origin: { kind: 'resume' } }).capture(
      batch(...facts),
      turnOf
    )
    const after = await events()
    expect(after.map(({ id }) => id)).toEqual([...before, expect.any(String)])
    expect(after.at(-1)).toMatchObject({ type: 'launch', origin: { kind: 'resume' } })
    await expect(memory.coverage()).resolves.toMatchObject({ conflicts: 0, rejected: 0 })
  })

  it('has other IDs under another project’s key', async () => {
    const one = granting()
    const otherKey = `other-${KEY}`
    const other = granting({ fingerprintKey: otherKey })
    const facts = [started('call-1'), settled()]
    await recorder(one.gate).capture(batch(...facts), turnOf)
    await recorder(other.gate).capture(
      { ...batch(...facts), key: trajectoryKeyDigest(otherKey) },
      turnOf
    )
    const known = new Set((await one.events()).map(({ id }) => id))
    expect((await other.events()).filter(({ id }) => known.has(id))).toEqual([])
  })

  it('is refused under a replaced key, and the next one starts a trace of its own', async () => {
    const { gate, events, state } = granting()
    const recording = recorder(gate, { calls: [stored('call-1', { state: 'completed' })] })
    await recording.capture(batch(started('call-1')), turnOf)
    const kept = await events()
    const fingerprintKey = `replaced-${KEY}`
    state.grant = state.grant && { ...state.grant, fingerprintKey }
    await expect(recording.capture(batch(ended('call-1')), turnOf)).resolves.toBeNull()
    expect(await events()).toEqual(kept)

    const fresh = {
      ...batch(settled()),
      epoch: 'epoch-2',
      key: trajectoryKeyDigest(fingerprintKey)
    }
    await recording.capture(fresh, turnOf)
    await recording.close()
    const added = (await events()).slice(kept.length)
    expect(added.map(({ type }) => type)).toEqual(['launch', 'settlement'])
    expect(added[0]?.source.epoch).not.toBe(kept[0]?.source.epoch)
  })

  it('shows what the sequence skipped as missing', async () => {
    const { gate, memory } = granting()
    const facts = [1, 5].map((position) => ({ ...started(`call-${position}`), sequence: position }))
    await expect(recorder(gate).capture({ ...batch(...facts), lost: 3 }, turnOf)).resolves.toEqual({
      lost: 3
    })
    await expect(memory.coverage()).resolves.toMatchObject({ missing: [{ from: 2, to: 4 }] })
  })

  it('refuses what a harness may not say, and counts it once however often it is sent', async () => {
    const { gate, events } = granting()
    const recording = recorder(gate)
    const secret = 'cat /Users/me/secret'
    const refused = batch(
      fact({ name: 'free-text', body: { ...started('call-1').body, name: secret } }),
      fact({ name: 'extra-field', body: { ...started('call-2').body, output: secret } }),
      fact({ name: 'own-launch', body: { type: 'launch', agent: 'pi-bolt' } }),
      started('call-3')
    )
    await expect(recording.capture(refused, turnOf)).resolves.toEqual({ lost: 3 })
    await expect(recording.capture(refused, turnOf)).resolves.toEqual({ lost: 3 })
    expect((await events()).map(({ type }) => type)).toEqual(['launch', 'tool'])
    expect(JSON.stringify(await events())).not.toContain(secret)
  })

  it('cannot replace the envelope through its body', async () => {
    const { gate, events } = granting()
    const forged = { ...started('call-1').body, id: 'chosen', scope: {}, version: 9 }
    await recorder(gate).capture(batch(fact({ name: 'forged', body: forged })), turnOf)
    expect((await events())[1]).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f]{64}$/),
      scope: { project: 'project-1', session: 'chat-1', attempt: 'pi-1', turn: TURN }
    })
  })

  it('says so when the host no longer knows the turn', async () => {
    const { gate, events } = granting()
    await recorder(gate).capture(batch(started('call-1')), async () => undefined)
    expect((await events())[1]?.scope.turn).toEqual({ unknown: 'turn_not_known' })
  })

  it('goes nowhere when the grant is withdrawn while its turns are looked up', async () => {
    const { gate, events, state } = granting()
    const recording = recorder(gate)
    const captured = recording.capture(batch(started('call-1')), async () => {
      state.grant = null
      return TURN
    })
    await expect(captured).resolves.toBeNull()
    expect(await events()).toEqual([])
  })

  it('is not counted as lost when collection ends before the events are accepted', async () => {
    const { gate, state } = granting()
    const recording = recorder(gate)
    const { grant } = state
    state.grant = grant && { ...grant, accept: async () => null }
    await expect(recording.capture(batch(started('call-1')), turnOf)).resolves.toBeNull()
    state.grant = grant
    await expect(recording.capture(batch(started('call-1')), turnOf)).resolves.toEqual({ lost: 0 })
  })

  it('turns others away while the consumer is still busy with it', async () => {
    const memory = createMemoryTrajectory()
    const asked = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    const { gate } = granting({
      accept: async (values) => {
        asked.resolve()
        await released.promise
        return memory.accept(values)
      }
    })
    const recording = recorder(gate)
    const first = recording.capture(batch(started('call-1')), turnOf)
    await asked.promise
    await expect(recording.capture(batch(started('call-1')), turnOf)).rejects.toThrow(
      TraceRecorderBusyError
    )
    released.resolve()
    await expect(first).resolves.toEqual({ lost: 0 })
  })
})

describe('an ending the harness never delivered', () => {
  it('comes from the chat’s stored result, which the harness’s own later replaces', async () => {
    const { gate, events } = granting()
    const calls: JournaledToolCall[] = [
      stored('call-1', { state: 'completed' }),
      stored('call-2', { state: 'running' })
    ]
    const recording = recorder(gate, { calls })
    await recording.capture(batch(started('call-1'), started('call-2'), settled()), turnOf)
    expect(outcomes(await events())).toHaveLength(2)
    expect(outcomes(await events())).toEqual(
      expect.arrayContaining(['success', { unknown: 'missing_close' }])
    )

    await recording.capture(batch(ended('call-1', 'failure')), turnOf)
    expect(outcomes(await events())).toContain('failure')
    expect(outcomes(await events())).not.toContain('success')
  })

  it('is no failure when the turn only completed around the call', async () => {
    const { gate, events } = granting()
    const recording = recorder(gate, { calls: [stored('call-1', { state: 'failed' })] })
    await recording.capture(batch(started('call-1'), settled()), turnOf)
    expect(outcomes(await events())).toEqual([{ unknown: 'failure_unproven' }])
  })

  it('is an interruption once the process is gone', async () => {
    const { gate, events } = granting()
    const calls: JournaledToolCall[] = [
      stored('call-1', { state: 'failed', endedAs: 'interrupted' }),
      stored('call-2', { state: 'failed', output: OUTPUT })
    ]
    const recording = recorder(gate, { calls })
    await recording.capture(
      batch(started('call-1'), started('call-2'), started('call-3'), ended('call-3')),
      turnOf
    )
    await recording.close()
    expect(outcomes(await events()).toSorted()).toEqual(['failure', 'interruption', 'success'])
    const cut = (await events()).find(
      (event) => 'outcome' in event && event.outcome === 'interruption'
    )
    expect(cut).toMatchObject({
      source: { id: 'quirky-host' },
      recovery: { interruption: { cause: 'process_exited', effect: { unknown: 'not_observed' } } }
    })
  })
})

describe('a turn whose process went away', () => {
  const settlements = (events: readonly TrajectoryEvent[]) =>
    events.flatMap((event) =>
      event.type === 'settlement' ? [[event.source.id, event.scope.turn, event.outcome]] : []
    )

  it.each<[JournaledTurn, unknown]>([
    [{ turnId: TURN, state: 'interrupted' }, 'interruption'],
    [{ turnId: TURN, state: 'interrupted', outcome: 'cancellation' }, 'cancellation'],
    [{ turnId: TURN, state: 'completed', outcome: 'success' }, 'success'],
    [{ turnId: TURN, state: 'completed' }, { unknown: 'no_verdict' }],
    [{ turnId: TURN, state: 'unverifiable' }, { unknown: 'unverifiable' }]
  ])('settles as the chat stored it: %j', async (turn, outcome) => {
    const { gate, events } = granting()
    const recording = recorder(gate, { turns: [{ turnId: 'earlier', state: 'interrupted' }, turn] })
    await recording.capture(batch(started('call-1')), turnOf)
    await recording.close()
    expect(settlements(await events())).toEqual([['quirky-host', TURN, outcome]])
  })

  it('stays open while the chat stored no end for it', async () => {
    const { gate, events } = granting()
    const recording = recorder(gate, { turns: [{ turnId: TURN, state: 'running' }] })
    await recording.capture(batch(started('call-1')), turnOf)
    await recording.close()
    expect(settlements(await events())).toEqual([])
  })

  it('is not settled again, also when a call of it is reported late', async () => {
    const { gate, events } = granting()
    const recording = recorder(gate, { turns: [{ turnId: TURN, state: 'interrupted' }] })
    await recording.capture(batch(started('call-1'), settled(), ended('call-1')), turnOf)
    await recording.close()
    expect(settlements(await events())).toEqual([['pi-bolt-extension', TURN, 'success']])
  })
})
