import { describe, expect, it, vi } from 'vitest'
import {
  createHandoffInputRouter,
  planHandoff,
  runHandoff,
  type HandoffCapabilities,
  type HandoffClient,
  type HandoffSession
} from './daemon-client-handoff'
import { WRITE_ACCEPTED } from '../../shared/pty-write-settlement'
import type { PtyDataEvent } from '../providers/pty-provider-events'
import type { PtySpawnResult } from '../providers/pty-spawn-result'

const capable: HandoffCapabilities = {
  change: 'client',
  daemonSupportsAttachOnly: true,
  newClientSupportsAttachOnly: true
}

function session(overrides: Partial<HandoffSession> = {}): HandoffSession {
  return {
    sessionId: 'pty-1',
    expectedIncarnationId: 'inc-1',
    spawning: false,
    remote: false,
    cols: 80,
    rows: 24,
    ...overrides
  }
}

function fakeClient(
  name: string,
  log: string[],
  options: {
    confirmed?: number | null
    attach?: Partial<PtySpawnResult>
    attachError?: Error
    streamed?: PtyDataEvent[]
  } = {}
): HandoffClient {
  const listeners = new Set<(event: PtyDataEvent) => void>()
  return {
    spawn: vi.fn<HandoffClient['spawn']>(async (opts): Promise<PtySpawnResult> => {
      log.push(`${name}.spawn attachOnly=${String(opts.attachOnly)}`)
      if (options.attachError) {
        throw options.attachError
      }
      for (const event of options.streamed ?? []) {
        listeners.forEach((listener) => listener(event))
      }
      return {
        id: opts.sessionId ?? 'pty-1',
        isReattach: true,
        incarnationId: 'inc-1',
        providerSequence: { value: 10, generation: 'continued' },
        ...options.attach
      }
    }),
    write: vi.fn((id: string, data: string) => {
      log.push(`${name}.write ${id}:${data}`)
    }),
    writeWithSettlement: vi.fn(async (id: string, data: string) => {
      log.push(`${name}.writeWithSettlement ${id}:${data}`)
      return WRITE_ACCEPTED
    }),
    onData: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    getConfirmedSequence: () => (options.confirmed === undefined ? 10 : options.confirmed),
    detach: vi.fn((id: string) => {
      log.push(`${name}.detach ${id}`)
    })
  }
}

describe('planHandoff', () => {
  const withCursor = (
    overrides: Partial<HandoffSession> = {},
    confirmedSequence: number | null = 5
  ) => ({
    ...session(overrides),
    confirmedSequence
  })

  it('hands off every provable session', () => {
    const plan = planHandoff([withCursor()], capable)
    expect(plan).toEqual({
      decisions: [{ sessionId: 'pty-1', action: 'handoff' }],
      route: 'handoff'
    })
  })

  it.each([
    ['daemon_lacks_attach_only', { ...capable, daemonSupportsAttachOnly: false }],
    ['new_client_lacks_attach_only', { ...capable, newClientSupportsAttachOnly: false }]
  ] as const)('refuses everything when %s', (reason, capabilities) => {
    const plan = planHandoff([withCursor()], capabilities)
    expect(plan.decisions).toEqual([{ sessionId: 'pty-1', action: 'refuse', reason }])
  })

  it('refuses a session mid-spawn and one without a provable cursor, keeping the rest', () => {
    const plan = planHandoff(
      [
        withCursor({ sessionId: 'a', spawning: true }),
        withCursor({ sessionId: 'b' }, null),
        withCursor({ sessionId: 'c' })
      ],
      capable
    )
    expect(plan.decisions).toEqual([
      { sessionId: 'a', action: 'refuse', reason: 'spawn_in_progress' },
      { sessionId: 'b', action: 'refuse', reason: 'no_stream_cursor' },
      { sessionId: 'c', action: 'handoff' }
    ])
    expect(plan.route).toBe('handoff-partial')
  })

  it('routes a daemon change that cannot hand off to the isolated host', () => {
    const plan = planHandoff([withCursor({ spawning: true })], { ...capable, change: 'daemon' })
    expect(plan.route).toBe('isolated-host')
  })
})

describe('runHandoff', () => {
  it('attaches attach-only, orders input around the confirmation, and never duplicates a write', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log, { confirmed: 12 })
    const newClient = fakeClient('new', log, {
      attach: { providerSequence: { value: 10, generation: 'continued' } },
      streamed: [
        { id: 'pty-1', data: 'a', seq: 11 },
        { id: 'pty-1', data: 'b', seq: 12 },
        { id: 'pty-1', data: 'c', seq: 13 }
      ]
    })
    const input = createHandoffInputRouter({ oldClient, newClient })

    input.write('pty-1', 'before')
    const running = runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input
    })
    input.write('pty-1', 'during')
    const report = await running
    input.write('pty-1', 'after')

    expect(report.results).toEqual([
      { sessionId: 'pty-1', status: 'handed-off', replay: [{ id: 'pty-1', data: 'c', seq: 13 }] }
    ])
    expect(log).toEqual([
      'old.write pty-1:before',
      'new.spawn attachOnly=true',
      'old.write pty-1:during',
      'old.detach pty-1',
      'new.write pty-1:after'
    ])
    expect(newClient.write).not.toHaveBeenCalledWith('pty-1', 'before')
  })

  it('aborts on an owner mismatch and keeps the old client attached and routed', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log, { attach: { incarnationId: 'inc-other' } })
    const input = createHandoffInputRouter({ oldClient, newClient })

    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input
    })
    input.write('pty-1', 'x')

    expect(report.results).toEqual([
      { sessionId: 'pty-1', status: 'aborted', reason: 'owner_mismatch' }
    ])
    expect(oldClient.detach).not.toHaveBeenCalled()
    expect(newClient.detach).toHaveBeenCalledWith('pty-1')
    expect(log).toContain('old.write pty-1:x')
  })

  it('aborts when the new client reattaches to a different process than it was asked for', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log, { attach: { isReattach: false } })
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input: createHandoffInputRouter({ oldClient, newClient })
    })
    expect(report.results[0]).toMatchObject({ status: 'aborted', reason: 'attached_new_process' })
    expect(oldClient.detach).not.toHaveBeenCalled()
  })

  it('aborts a sequence gap: the new client has not reached what the old one confirmed', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log, { confirmed: 20 })
    const newClient = fakeClient('new', log)
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input: createHandoffInputRouter({ oldClient, newClient })
    })
    expect(report.results[0]).toMatchObject({ status: 'aborted', reason: 'sequence_not_caught_up' })
    expect(oldClient.detach).not.toHaveBeenCalled()
  })

  it('aborts when the provider sequence restarted', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log, {
      attach: { providerSequence: { value: 0, generation: 'reset' } }
    })
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input: createHandoffInputRouter({ oldClient, newClient })
    })
    expect(report.results[0]).toMatchObject({
      status: 'aborted',
      reason: 'sequence_generation_reset'
    })
  })

  it('aborts and keeps the old client when the attach itself fails', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log, { attachError: new Error('session not found') })
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session()],
      capabilities: capable,
      input: createHandoffInputRouter({ oldClient, newClient })
    })
    expect(report.results[0]).toMatchObject({ status: 'aborted', reason: 'attach_failed' })
    expect(oldClient.detach).not.toHaveBeenCalled()
  })

  it('never contacts the new client for refused sessions', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log)
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [session({ spawning: true })],
      capabilities: capable,
      input: createHandoffInputRouter({ oldClient, newClient })
    })
    expect(report.results).toEqual([
      { sessionId: 'pty-1', status: 'refused', reason: 'spawn_in_progress' }
    ])
    expect(newClient.spawn).not.toHaveBeenCalled()
  })

  it('treats a remote provider session exactly like a local one', async () => {
    const log: string[] = []
    const oldClient = fakeClient('old', log)
    const newClient = fakeClient('new', log)
    const input = createHandoffInputRouter({ oldClient, newClient })
    const report = await runHandoff({
      oldClient,
      newClient,
      sessions: [
        session({ remote: true }),
        session({ sessionId: 'pty-2', remote: true, spawning: true })
      ],
      capabilities: capable,
      input
    })
    expect(report.results.map((result) => result.status)).toEqual(['handed-off', 'refused'])
  })
})
