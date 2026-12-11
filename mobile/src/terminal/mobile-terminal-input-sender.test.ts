import { describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_ORDERED_INPUT_CAPABILITY,
  TERMINAL_ORDERED_INPUT_WINDOW
} from '../../../src/shared/terminal-ordered-input'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import {
  MobileTerminalInputSender,
  supportsOrderedTerminalInput
} from './mobile-terminal-input-sender'

const sessionId = '00000000-0000-4000-8000-000000000000'
const scope = { terminal: 'test-terminal', client: { id: 'test-phone', type: 'mobile' } } as const
const response = (result: unknown): RpcResponse => ({ id: 'test-frame', ok: true, result })

function clientWith(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

function heldReply() {
  let release!: (reply: RpcResponse) => void
  const pending = new Promise<RpcResponse>((resolve) => {
    release = resolve
  })
  return { pending, release }
}

describe('mobile ordered terminal input', () => {
  it('sends a second input before the first reply without changing terminal or ordinal', async () => {
    const first = heldReply()
    const second = heldReply()
    const issued = Promise.withResolvers<void>()
    const request = vi
      .fn<RpcClient['sendRequest']>()
      .mockResolvedValueOnce(response({ inputSessionId: sessionId }))
      .mockReturnValueOnce(first.pending)
      .mockImplementationOnce(() => {
        issued.resolve()
        return second.pending
      })
    const client = clientWith(request)
    const sender = new MobileTerminalInputSender()
    const a = sender.request(client, { ...scope, text: 'a' }, true)
    const b = sender.request(client, { ...scope, text: 'b' }, true)
    await issued.promise
    expect(request.mock.calls.map(([method, params]) => [method, params])).toEqual([
      ['terminal.openInputSession', scope],
      ['terminal.sendOrderedInput', { ...scope, text: 'a', inputSequence: { sessionId, seq: 1 } }],
      ['terminal.sendOrderedInput', { ...scope, text: 'b', inputSequence: { sessionId, seq: 2 } }]
    ])
    first.release(response({ inputSettlement: 'accepted' }))
    second.release(response({ inputSettlement: 'accepted' }))
    await expect(Promise.all([a, b])).resolves.toEqual(['accepted', 'accepted'])
  })

  it('drops a dependent unsent suffix when delivery is uncertain at the window limit', async () => {
    const inFlight = Array.from({ length: TERMINAL_ORDERED_INPUT_WINDOW }, heldReply)
    const full = Promise.withResolvers<void>()
    const request = vi
      .fn<RpcClient['sendRequest']>()
      .mockResolvedValueOnce(response({ inputSessionId: sessionId }))
    for (const [index, reply] of inFlight.entries()) {
      request.mockImplementationOnce(() => {
        if (index === inFlight.length - 1) {
          full.resolve()
        }
        return reply.pending
      })
    }
    const client = clientWith(request)
    const sender = new MobileTerminalInputSender()
    const queued = Array.from({ length: inFlight.length + 1 }, (_, index) =>
      sender.request(client, { ...scope, text: String(index) }, true)
    )
    await full.promise
    inFlight[0].release(response({ inputSettlement: 'unconfirmed' }))
    const settlements = await Promise.all(queued)
    expect(settlements).toEqual([...inFlight.map(() => 'unconfirmed'), 'refused'])
    expect(request).toHaveBeenCalledTimes(inFlight.length + 1)
    inFlight.slice(1).forEach(({ release }) => release(response({ inputSettlement: 'refused' })))
  })

  it('keeps one ordinary write in flight when the paired relay did not advertise ordering', async () => {
    const first = heldReply()
    const accepted = response({ send: { accepted: true } })
    const capable = supportsOrderedTerminalInput([TERMINAL_ORDERED_INPUT_CAPABILITY], [])
    const request = vi
      .fn<RpcClient['sendRequest']>()
      .mockReturnValueOnce(first.pending)
      .mockResolvedValueOnce(accepted)
    const client = clientWith(request)
    const sender = new MobileTerminalInputSender()
    const a = sender.request(client, { ...scope, text: 'a' }, capable)
    const b = sender.request(client, { ...scope, text: 'b' }, capable)
    expect(request.mock.calls.map(([method]) => method)).toEqual(['terminal.send'])
    first.release(accepted)
    await expect(Promise.all([a, b])).resolves.toEqual(['accepted', 'accepted'])
    expect(request.mock.calls.map(([method]) => method)).toEqual(['terminal.send', 'terminal.send'])
  })
})
