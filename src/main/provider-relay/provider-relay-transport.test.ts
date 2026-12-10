import { expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import type { ProviderRelayAttachResult } from '../daemon/daemon-provider-relay-protocol'
import { ProviderRelayChannel } from './provider-relay-channel'
import { ProviderRelayTransport } from './provider-relay-transport'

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
  } finally {
    firstAck.resolve()
    transport.release()
  }
})
