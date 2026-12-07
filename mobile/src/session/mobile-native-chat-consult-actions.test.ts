import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { createMobileConsultActions } from './mobile-native-chat-consult-actions'

function fakeClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

const accepted: RpcResponse = { id: 'rpc', ok: true, result: { ok: true } }

function setup(answer: RpcResponse) {
  const sendRequest = vi.fn(async () => answer)
  const client = fakeClient(sendRequest)
  let fence: number | null = 7
  const actions = createMobileConsultActions({
    client,
    sessionId: 'peer-tab',
    leadSessionId: 'lead',
    fence: () => fence
  })
  return { actions, sendRequest, setFence: (next: number | null) => (fence = next) }
}

describe('createMobileConsultActions', () => {
  it("fences a write to the tab's own session and names the lead it acts on", async () => {
    const { actions, sendRequest } = setup(accepted)

    expect(await actions.startFresh('saved:fable')).toEqual({ status: 'accepted' })

    expect(sendRequest).toHaveBeenCalledWith(
      'agentSession.consult.startFresh',
      expect.objectContaining({
        leadSessionId: 'lead',
        peerKey: 'saved:fable',
        envelope: expect.objectContaining({ sessionId: 'peer-tab', expectedRuntimeFence: 7 })
      }),
      expect.anything()
    )
  })

  it("words the host's refusal for the owner, and sends nothing before the chat has a fence", async () => {
    const refused = setup({
      id: 'rpc',
      ok: false,
      error: { code: 'peer-unavailable', message: '' }
    })
    expect(await refused.actions.retry('c1', 'saved:neon')).toEqual({
      status: 'refused',
      message: "That peer's harness isn't available on this host."
    })

    const starting = setup(accepted)
    starting.setFence(null)
    expect((await starting.actions.resolve('p1', 'dismissed')).status).toBe('refused')
    expect(starting.sendRequest).not.toHaveBeenCalled()
  })
})
