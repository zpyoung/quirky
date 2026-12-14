// Where the structured composer's one send seam takes an `@@` or `/debate` draft: to the chat's
// consult calls where the host serves them, never as text to the lead; any other draft as before.

import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../src/shared/structured-agent-session-reducer'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import { useMobileStructuredSendWithOutcome } from './use-mobile-structured-send-with-outcome'

const asyncStorage = vi.hoisted(() => ({ getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: asyncStorage }))

type Send = ReturnType<typeof useMobileStructuredSendWithOutcome>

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

function consultActions(): MobileConsultActions {
  const accepted = async () => ({ status: 'accepted' as const })
  return {
    ownerSend: vi.fn(accepted),
    debateStart: vi.fn(accepted),
    retry: vi.fn(accepted),
    stopPeer: vi.fn(accepted),
    startFresh: vi.fn(accepted),
    markOpen: vi.fn(accepted),
    resolve: vi.fn(accepted),
    continueToLead: vi.fn(accepted),
    debateControl: vi.fn(accepted),
    destinations: async () => [],
    exportDebate: vi.fn(accepted)
  }
}

async function mountSend(consult: MobileConsultActions | null) {
  const sendRequest = vi.fn(async (): Promise<RpcResponse> => ({
    id: 'rpc',
    ok: true,
    result: { ok: true, value: { accepted: true } }
  }))
  const client = fakeClient(sendRequest)
  const onSendError = vi.fn()
  const state: StructuredAgentSessionState = { ...EMPTY_STRUCTURED_AGENT_SESSION, fence: 3 }
  let send: Send | null = null
  function Probe(): null {
    send = useMobileStructuredSendWithOutcome({
      agent: 'claude',
      client,
      sessionId: 'lead',
      enabled: true,
      queueCapable: false,
      commandsWait: false,
      stateRef: { current: state },
      stopping: false,
      accept: vi.fn(),
      hold: vi.fn(),
      commandPending: { current: false },
      controller: {
        snapshot: [],
        setOption: vi.fn(async () => true),
        invokeAction: vi.fn(async () => true),
        conversationCommands: ['clear', 'compact']
      },
      onSendError,
      consult
    })
    return null
  }
  await act(async () => {
    create(createElement(Probe))
  })
  const run = async (
    text: string,
    attachments: Parameters<Send>[3] = []
  ): Promise<MobileNativeChatSendOutcome> => {
    let outcome: MobileNativeChatSendOutcome = 'rejected'
    await act(async () => {
      outcome = await send!(text, undefined, undefined, attachments)
    })
    return outcome
  }
  return { run, sendRequest, onSendError }
}

describe('useMobileStructuredSendWithOutcome with consults', () => {
  it('sends an @@ draft as the owner consult, with its images, and nothing to the lead (SC-13)', async () => {
    const consult = consultActions()
    const { run, sendRequest } = await mountSend(consult)

    const outcome = await run('@@sol is moving the flag inside the lock enough?', [
      { path: '/host/shot.png', previewUri: 'file://shot.png' }
    ])

    expect(outcome).toBe('accepted')
    expect(consult.ownerSend).toHaveBeenCalledWith(
      '@@sol is moving the flag inside the lock enough?',
      [{ type: 'image-ref', path: '/host/shot.png' }]
    )
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('starts a /debate with its peer, rounds and topic (SC-21)', async () => {
    const consult = consultActions()
    const { run, sendRequest } = await mountSend(consult)

    await run('/debate @@neon 3 is a per-worktree cache the right call?')

    expect(consult.debateStart).toHaveBeenCalledWith({
      peer: { kind: 'name', name: 'neon' },
      rounds: 3,
      topic: 'is a per-worktree cache the right call?'
    })
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('refuses a malformed /debate or one with attachments instead of sending it as text', async () => {
    const consult = consultActions()
    const { run, sendRequest, onSendError } = await mountSend(consult)

    expect(await run('/debate @@neon')).toBe('rejected')
    expect(
      await run('/debate @@neon caches?', [{ path: '/host/a.png', previewUri: 'file://a.png' }])
    ).toBe('rejected')

    expect(onSendError).toHaveBeenCalledTimes(2)
    expect(consult.debateStart).not.toHaveBeenCalled()
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('shows the host refusal, and hands back the draft of a send it could not confirm', async () => {
    const consult = consultActions()
    vi.mocked(consult.ownerSend)
      .mockResolvedValueOnce({ status: 'refused', message: 'No saved peer has that name.' })
      .mockResolvedValueOnce({ status: 'unknown', message: 'not confirmed' })
    const { run, onSendError } = await mountSend(consult)

    expect(await run('@@nobody hi')).toBe('rejected')
    expect(onSendError).toHaveBeenLastCalledWith('No saved peer has that name.')
    expect(await run('@@nobody hi')).toBe('rejected')
    expect(onSendError).toHaveBeenLastCalledWith('not confirmed')
  })

  it('sends a draft with no mention, and any draft where the host serves no consults, to the lead', async () => {
    const consult = consultActions()
    const served = await mountSend(consult)
    await served.run('see @src/app.ts and the @@ -12,4 +12,6 @@ hunk')
    expect(consult.ownerSend).not.toHaveBeenCalled()
    expect(served.sendRequest).toHaveBeenCalledWith(
      'agentSession.send',
      expect.anything(),
      expect.anything()
    )

    const older = await mountSend(null)
    await older.run('@@neon is it safe?')
    expect(older.sendRequest).toHaveBeenCalledWith(
      'agentSession.send',
      expect.anything(),
      expect.anything()
    )
  })
})
