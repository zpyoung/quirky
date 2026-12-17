import { describe, expect, it, vi } from 'vitest'
import type { DaemonPtyRouterDataEvent } from './daemon-pty-router-events'
import type { PtySpawnResult } from '../providers/pty-spawn-result'
import {
  buildHandoffSessions,
  createDaemonHandoffClient,
  daemonSupportsAttachOnly,
  type HandoffAdapterSurface
} from './daemon-client-handoff-adapter'
import { STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION } from './daemon-protocol-version'

function fakeAdapter(spawnResult: PtySpawnResult = { id: 's1' }) {
  const listeners = new Set<(event: DaemonPtyRouterDataEvent) => void>()
  const detachSession = vi.fn()
  const spawn = vi.fn(async (_opts: Parameters<HandoffAdapterSurface['spawn']>[0]) => spawnResult)
  const adapter: HandoffAdapterSurface = {
    protocolVersion: STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION,
    detachSession,
    spawn,
    write: vi.fn(() => true),
    writeWithSettlement: vi.fn(async () => ({ outcome: 'accepted' as const })),
    onData: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }
  }
  return {
    adapter,
    spawn,
    detachSession,
    emit: (event: DaemonPtyRouterDataEvent) => listeners.forEach((listener) => listener(event)),
    listenerCount: () => listeners.size
  }
}

describe('createDaemonHandoffClient', () => {
  it('forwards only the attach-only spawn fields to the adapter', async () => {
    const fake = fakeAdapter()
    const client = createDaemonHandoffClient(fake.adapter, { detachSession: vi.fn() })
    await client.spawn({
      sessionId: 's1',
      cols: 100,
      rows: 30,
      attachOnly: true,
      expectedIncarnationId: 'inc-1',
      expectedIncarnationIsAuthoritative: true
    })
    expect(fake.spawn).toHaveBeenCalledWith({
      sessionId: 's1',
      cols: 100,
      rows: 30,
      attachOnly: true,
      expectedIncarnationId: 'inc-1',
      expectedIncarnationIsAuthoritative: true
    })
  })

  it('tracks the highest stream sequence per session, seeded from the attach boundary', async () => {
    const fake = fakeAdapter({ id: 's1', providerSequence: { value: 10, generation: 'continued' } })
    const client = createDaemonHandoffClient(fake.adapter, { detachSession: vi.fn() })
    expect(client.getConfirmedSequence('s1')).toBeNull()
    await client.spawn({ sessionId: 's1', cols: 80, rows: 24 })
    expect(client.getConfirmedSequence('s1')).toBe(10)
    fake.emit({ id: 's1', data: 'a', seq: 14 })
    fake.emit({ id: 's1', data: 'b', seq: 12 })
    fake.emit({ id: 's2', data: 'c', seq: 99 })
    fake.emit({ id: 's1', data: 'no seq' })
    expect(client.getConfirmedSequence('s1')).toBe(14)
    expect(client.getConfirmedSequence('s2')).toBe(99)
  })

  it('restarts the cursor when the attach reports a reset generation', async () => {
    const fake = fakeAdapter({ id: 's1', providerSequence: { value: 3, generation: 'reset' } })
    const client = createDaemonHandoffClient(fake.adapter, { detachSession: vi.fn() })
    fake.emit({ id: 's1', data: 'a', seq: 500 })
    await client.spawn({ sessionId: 's1', cols: 80, rows: 24 })
    expect(client.getConfirmedSequence('s1')).toBe(3)
  })

  it('detaches through the injected release and forgets the cursor', () => {
    const fake = fakeAdapter()
    const detachSession = vi.fn()
    const client = createDaemonHandoffClient(fake.adapter, { detachSession })
    fake.emit({ id: 's1', data: 'a', seq: 5 })
    client.detach('s1')
    expect(detachSession).toHaveBeenCalledWith('s1')
    expect(client.getConfirmedSequence('s1')).toBeNull()
  })

  it('defaults detach to the adapter own non-killing release', () => {
    const fake = fakeAdapter()
    createDaemonHandoffClient(fake.adapter).detach('s1')
    expect(fake.detachSession).toHaveBeenCalledWith('s1')
  })

  it('stops tracking on dispose', () => {
    const fake = fakeAdapter()
    const client = createDaemonHandoffClient(fake.adapter, { detachSession: vi.fn() })
    expect(fake.listenerCount()).toBe(1)
    client.dispose()
    expect(fake.listenerCount()).toBe(0)
  })
})

describe('daemonSupportsAttachOnly', () => {
  it('requires the stable attach-only protocol version', () => {
    expect(
      daemonSupportsAttachOnly({ protocolVersion: STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION })
    ).toBe(true)
    expect(
      daemonSupportsAttachOnly({
        protocolVersion: STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION - 1
      })
    ).toBe(false)
  })
})

describe('buildHandoffSessions', () => {
  it('marks in-flight spawns as spawning without an owner and flags remote sessions', () => {
    const sessions = buildHandoffSessions({
      processes: [
        { id: 'a', incarnationId: 'inc-a' },
        { id: 'b', incarnationId: 'inc-b' },
        { id: 'a', incarnationId: 'inc-a' }
      ],
      inFlightSpawns: [
        { sessionId: 'b', cols: 90, rows: 20 },
        { sessionId: 'c', cols: 70, rows: 10 }
      ],
      sizeOf: () => ({ cols: 120, rows: 40 }),
      isRemote: (id) => id === 'a'
    })
    expect(sessions).toEqual([
      {
        sessionId: 'a',
        expectedIncarnationId: 'inc-a',
        spawning: false,
        remote: true,
        cols: 120,
        rows: 40
      },
      {
        sessionId: 'b',
        expectedIncarnationId: undefined,
        spawning: true,
        remote: false,
        cols: 120,
        rows: 40
      },
      {
        sessionId: 'c',
        expectedIncarnationId: undefined,
        spawning: true,
        remote: false,
        cols: 70,
        rows: 10
      }
    ])
  })
})
