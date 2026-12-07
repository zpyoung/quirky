import './unused-default-rpc-methods.test-fixture'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAvatarSessionIdProvider } from '../../avatar/avatar-session-identity'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { defineMethod, type RpcRequest } from './core'
import { RpcDispatcher } from './dispatcher'
import { DESKTOP_RPC_CALLER } from './rpc-caller-identity'

const AVATAR_SESSION_ID = 'agent-session-0123456789abcdef0123456789abcdef'
const OTHER_SESSION_ID = 'agent-session-fedcba9876543210fedcba9876543210'

describe('rpc request admission: the avatar session', () => {
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  function createHarness() {
    const terminalSend = vi.fn(() => ({ sent: true }))
    const agentSessionSend = vi.fn(() => ({ ok: true }))
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers are fakes; admission and response metadata read only getRuntimeId.
      runtime: { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService,
      methods: [
        defineMethod({
          name: 'terminal.send',
          permission: 'workspace',
          params: z.object({ text: z.string() }),
          handler: terminalSend
        }),
        defineMethod({
          name: 'agentSession.send',
          permission: 'workspace',
          params: z.looseObject({}),
          handler: agentSessionSend
        })
      ]
    })
    return { dispatcher, terminalSend, agentSessionSend }
  }

  const claimingRequests: [string, (sessionId: string) => Partial<RpcRequest>][] = [
    [
      'session claim',
      (sessionId) => ({ orchestrationCompatibilityEvidence: { agentSessionId: sessionId } })
    ],
    ['caller hint', (sessionId) => ({ caller: { agentSessionId: sessionId } })]
  ]

  function terminalSendRequest(extra: Partial<RpcRequest>): RpcRequest {
    return {
      id: 'rpc_1',
      authToken: 'token',
      method: 'terminal.send',
      params: { text: 'hi' },
      ...extra
    }
  }

  it.each(claimingRequests)(
    "refuses a request naming the avatar's session by %s before the handler runs",
    async (_label, claim) => {
      setAvatarSessionIdProvider(() => AVATAR_SESSION_ID)
      const { dispatcher, terminalSend } = createHarness()

      const response = await dispatcher.dispatch(terminalSendRequest(claim(AVATAR_SESSION_ID)), {
        caller: DESKTOP_RPC_CALLER
      })

      expect(response).toMatchObject({ ok: false, error: { code: 'caller_not_allowed' } })
      expect(terminalSend).not.toHaveBeenCalled()
    }
  )

  it.each(claimingRequests)(
    'admits a request naming another session by %s while the avatar runs',
    async (_label, claim) => {
      setAvatarSessionIdProvider(() => AVATAR_SESSION_ID)
      const { dispatcher, terminalSend } = createHarness()

      const response = await dispatcher.dispatch(terminalSendRequest(claim(OTHER_SESSION_ID)))

      expect(response).toMatchObject({ ok: true, result: { sent: true } })
      expect(terminalSend).toHaveBeenCalledOnce()
    }
  )

  it('changes nothing when no avatar is registered', async () => {
    const { dispatcher, terminalSend } = createHarness()

    const response = await dispatcher.dispatch(
      terminalSendRequest({ caller: { agentSessionId: AVATAR_SESSION_ID } })
    )

    expect(response).toMatchObject({ ok: true, result: { sent: true } })
    expect(terminalSend).toHaveBeenCalledOnce()
  })

  it("refuses an agent's send into the avatar's chat before the handler runs", async () => {
    setAvatarSessionIdProvider(() => AVATAR_SESSION_ID)
    const { dispatcher, agentSessionSend } = createHarness()

    const response = await dispatcher.dispatch({
      id: 'rpc_2',
      authToken: 'token',
      method: 'agentSession.send',
      params: { envelope: { sessionId: AVATAR_SESSION_ID } }
    })

    expect(response).toMatchObject({ ok: false, error: { code: 'caller_not_allowed' } })
    expect(agentSessionSend).not.toHaveBeenCalled()
  })
})
