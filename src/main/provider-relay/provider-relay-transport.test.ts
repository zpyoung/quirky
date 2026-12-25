import { afterEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import * as daemonProcessInspection from '../daemon/daemon-process-inspection'
import type {
  ProviderRelayAttachResult,
  ProviderRelayExit
} from '../daemon/daemon-provider-relay-protocol'
import { DaemonProtocolError } from '../daemon/types'
import * as relayConnection from './connect-provider-relay-channel'
import { ProviderRelayChannel } from './provider-relay-channel'
import { ProviderRelayTransport } from './provider-relay-transport'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('acks durable rows before handback, leaving later output in the daemon for the next reader', async () => {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let receive: ((event: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    receive = listener
    return () => {
      receive = undefined
    }
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const call = (event: 'relayData' | 'relayAckWanted', seq: number, line?: string) =>
    receive?.({ type: 'event', event, sessionId: 'r', payload: { seq, line } })
  const firstAck = Promise.withResolvers<void>()
  const requests: unknown[] = []
  vi.spyOn(client, 'request').mockImplementation(async (type, payload) => {
    switch (type) {
      case 'relayAttach':
        return {
          replayThroughSeq: 0,
          pending: [],
          maxClientRequestId: null,
          initializeResultSent: false,
          stderrTail: '',
          exit: null
        } satisfies ProviderRelayAttachResult
      case 'relayAck':
        requests.push(payload)
        if (requests.length === 1) {
          await firstAck.promise
        }
        return {}
      case 'relayDetach':
        requests.push(type)
        return {}
      case 'relayList':
        return {
          daemonInstance: 'daemon',
          relays: [{ relayId: 'r', pid: 123, attached: false, exit: null }]
        }
      default:
        throw new Error(`Unexpected request: ${type}`)
    }
  })
  const channel = new ProviderRelayChannel(client, 53, 'daemon', true, true)
  const delivered: string[] = []
  const transport = new ProviderRelayTransport(
    { channel, relayId: 'r', pid: 123, fromSeq: 0, reattaching: false },
    {
      data: (seq, line) => {
        delivered.push(line)
        transport.taken(seq)
      },
      ended: vi.fn(),
      fault: vi.fn(),
      release: vi.fn()
    }
  )
  try {
    await transport.attach()
    await transport.releaseReplay({
      flush: () => true,
      written: async () => ({ ok: true }),
      turnId: () => null
    })
    call('relayData', 1, 'first')
    call('relayAckWanted', 1)
    // The reader answers daemon pressure without waiting for its periodic ack.
    await Promise.resolve()
    expect(requests).toEqual([{ relayId: 'r', seq: 1 }])
    call('relayData', 2, 'already delivered')
    const detached = transport.detach()
    call('relayData', 3, 'must replay')
    transport.resume()
    expect(delivered).toEqual(['first', 'already delivered'])
    firstAck.resolve()
    await expect(detached).resolves.toBe(true)
    expect(requests).toEqual([{ relayId: 'r', seq: 1 }, { relayId: 'r', seq: 2 }, 'relayDetach'])
    // The kept agent belongs to the next reader, so a late close must not reach for it.
    const connect = vi.spyOn(relayConnection, 'connectProviderRelayChannel')
    await expect(transport.close()).resolves.toBe(false)
    expect(connect).not.toHaveBeenCalled()
  } finally {
    firstAck.resolve()
    transport.release()
  }
})

function relayReader({ reattaching = false } = {}) {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let receive: ((event: unknown) => void) | undefined
  let disconnected: (() => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    receive = listener
    return () => {}
  })
  vi.spyOn(client, 'onDisconnected').mockImplementation((listener) => {
    disconnected = listener
    return () => {}
  })
  vi.spyOn(client, 'request').mockImplementation(async () => {
    if (reattaching) {
      receive?.({
        type: 'event',
        event: 'relayInitialize',
        sessionId: 'r',
        payload: { seq: 0, line: '{}' }
      })
    }
    return {
      replayThroughSeq: 0,
      pending: [],
      maxClientRequestId: null,
      initializeResultSent: reattaching,
      stderrTail: '',
      exit: null
    } satisfies ProviderRelayAttachResult
  })
  const ended = Promise.withResolvers<ProviderRelayExit>()
  const onEnded = vi.fn(ended.resolve)
  const transport = new ProviderRelayTransport(
    {
      channel: new ProviderRelayChannel(client, 53, 'daemon', true, true),
      relayId: 'r',
      pid: 4242,
      fromSeq: 0,
      reattaching
    },
    { data: vi.fn(), ended: onEnded, fault: vi.fn(), release: vi.fn() }
  )
  return { transport, onEnded, ended: ended.promise, loseDaemon: () => disconnected?.() }
}

it('proves a lost agent gone by its process group when another daemon took the endpoint', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockRejectedValue(
    new DaemonProtocolError('Provider relay daemon no longer matches the recorded start')
  )
  const group = vi
    .spyOn(daemonProcessInspection, 'inspectProcessSignal')
    .mockReturnValue('occupied')
  const { transport, onEnded, loseDaemon } = relayReader()
  await transport.attach()

  loseDaemon()
  const whileRunning = transport.close()
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(whileRunning).resolves.toBe(false)
  expect(group).toHaveBeenCalledWith(-4242)
  expect(onEnded).not.toHaveBeenCalled()

  group.mockReturnValue('missing')
  await expect(transport.close()).resolves.toBe(true)
  expect(transport.exited).toBe(true)
  await expect(transport.close()).resolves.toBe(true)
  expect(onEnded).toHaveBeenCalledOnce()
})

it('closes an agent whose daemon outlived the lost connection without being asked', async () => {
  const group = vi
    .spyOn(daemonProcessInspection, 'inspectProcessSignal')
    .mockReturnValue('occupied')
  const survivor = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  const closed: unknown[] = []
  vi.spyOn(survivor, 'request').mockImplementation(async (type, payload) => {
    if (type === 'relayList') {
      return { relays: [{ relayId: 'r', pid: 4242 }] }
    }
    closed.push([type, payload])
    group.mockReturnValue('missing')
    return {}
  })
  vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(
    new ProviderRelayChannel(survivor, 53, 'daemon')
  )
  const { transport, ended } = relayReader()
  await transport.attach()

  transport.fail(new Error('Provider relay output exceeded the reader buffer'))
  await expect(ended).resolves.toEqual({ code: null, signal: null })
  expect(closed).toEqual([['relayClose', { relayId: 'r', grace: undefined }]])
  expect(transport.closeRequested).toBe(false)
})

it('leaves a kept agent alone when contact is lost before its replay landed', async () => {
  const connect = vi.spyOn(relayConnection, 'connectProviderRelayChannel')
  const { transport, onEnded, loseDaemon } = relayReader({ reattaching: true })
  await transport.attach()

  loseDaemon()
  await expect(transport.close()).resolves.toBe(false)
  expect(connect).not.toHaveBeenCalled()
  expect(onEnded).not.toHaveBeenCalled()
})
