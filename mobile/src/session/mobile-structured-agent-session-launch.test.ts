import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/types'
import { createMobileStructuredAgentSession } from './mobile-structured-agent-session-launch'
import { mobileCreatedStructuredSession } from './mobile-created-structured-sessions'

const acceptedCreateResult = {
  ok: true,
  replayed: false,
  fence: 1,
  cursor: { epoch: 'epoch-1', sequence: 0 },
  value: {
    sessionId: 'codex_session_1',
    fence: 1,
    page: {
      sessionId: 'codex_session_1',
      epoch: 'epoch-1',
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: null, newest: null, nextCursor: { epoch: 'epoch-1', sequence: 0 } },
      liveCursor: { epoch: 'epoch-1', sequence: 0 },
      hasOlder: false,
      hasNewer: false
    },
    unconfirmedClientMessageIds: []
  }
}
const SUPPORTED = rpcOk({ supported: true })
const CREATED = rpcOk(acceptedCreateResult)
const PAYLOAD_FINGERPRINT = /^[0-9a-f]{64}$/

const clientReturning = (...responses: RpcResponse[]) => rpcTestClient(responses)
const launch = (client: ReturnType<typeof rpcTestClient>, agent: 'codex' | 'claude' = 'codex') =>
  createMobileStructuredAgentSession(client, 'workspace-1', agent)
const methodsSent = (client: ReturnType<typeof rpcTestClient>) =>
  client.sendRequest.mock.calls.map(([method]) => method)

/** A refusal as the RPC error itself, or nested in an accepted mutation envelope. */
function refusalAt(location: string, refusal: Record<string, unknown>): RpcResponse {
  return location === 'nested'
    ? rpcOk({ ok: false, refusal })
    : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the malformed-message rows are exactly what the launcher must tolerate.
      ({ ...rpcFail(''), error: refusal } as ReturnType<typeof rpcFail>)
}

/** A create that keeps throwing `errors` after the host confirms support. */
function throwingCreate(...errors: Error[]) {
  const client = clientReturning(SUPPORTED)
  client.sendRequest.mockResolvedValueOnce(SUPPORTED)
  for (const error of errors.slice(0, -1)) {
    client.sendRequest.mockRejectedValueOnce(error)
  }
  client.sendRequest.mockRejectedValue(errors.at(-1))
  return client
}

const responseLost = () => markRpcDeliveryUnknown(new Error('response lost'))

describe('mobile structured agent-session launch', () => {
  it.each([false, true])(
    'keeps the no-message startup fallback from the host (nested refusal %s)',
    async (nested) => {
      const message = "Codex isn't signed in. Run `codex login`. Credentials expired."
      const refusal = {
        code: 'agent_session_operation_invalid',
        message,
        details: { reason: 'notSignedIn' }
      }
      const result = await launch(
        clientReturning(SUPPORTED, refusalAt(nested ? 'nested' : 'top-level', refusal))
      )
      expect(result).toEqual({ kind: 'unknown', message })
      expect(
        result.kind !== 'created' && result.kind !== 'unsupported' && result.message
      ).not.toContain('send your message again')
    }
  )

  it.each(['codex', 'claude'] as const)(
    'creates a %s session through the structured intent after support is confirmed',
    async (agent) => {
      const sessionId = expect.stringMatching(new RegExp(`^${agent}_[A-Za-z0-9_]{8,128}$`))
      const client = clientReturning(
        SUPPORTED,
        rpcOk({
          ...acceptedCreateResult,
          value: { ...acceptedCreateResult.value, sessionId: `${agent}_session_1` }
        })
      )

      await expect(launch(client, agent)).resolves.toMatchObject({
        kind: 'created',
        sessionId: agent === 'claude' ? 'claude_session_1' : sessionId
      })
      expect(client.sendRequest).toHaveBeenNthCalledWith(1, 'agentSession.createSupport', {
        worktree: 'id:workspace-1',
        agent
      })
      expect(client.sendRequest).toHaveBeenNthCalledWith(
        2,
        'agentSession.create',
        expect.objectContaining({
          worktree: 'id:workspace-1',
          agent,
          envelope: expect.objectContaining({
            sessionId,
            expectedRuntimeFence: null,
            payloadFingerprint: expect.stringMatching(PAYLOAD_FINGERPRINT)
          })
        }),
        expect.objectContaining({ budgetSpansConnect: true })
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create params were matched above.
      const params = client.sendRequest.mock.calls[1]?.[1] as { envelope: { sessionId: string } }
      // Its picker treats it as a new chat, as the desktop does one its own view launched.
      expect(mobileCreatedStructuredSession(params.envelope.sessionId)).toEqual({
        worktree: 'id:workspace-1'
      })
    }
  )

  it('continues saved history without sending an opening message, and refuses a retired host before create', async () => {
    const source = { providerSessionId: 'saved-conversation' }
    const client = clientReturning(SUPPORTED, CREATED)
    const retired = clientReturning(SUPPORTED, CREATED)
    await expect(
      createMobileStructuredAgentSession(client, 'workspace-1', 'codex', {
        source,
        assertCurrent: () => {}
      })
    ).resolves.toMatchObject({ kind: 'created' })
    const params = client.sendRequest.mock.calls[1]?.[1]
    expect(params).toMatchObject({ worktree: 'id:workspace-1', resumeFrom: source })
    expect(params).not.toHaveProperty('firstMessage')
    await expect(
      createMobileStructuredAgentSession(retired, 'workspace-1', 'codex', {
        source,
        assertCurrent: () => {
          throw new Error('History host changed')
        }
      })
    ).rejects.toThrow('History host changed')
    expect(methodsSent(retired)).toEqual(['agentSession.createSupport'])
  })

  it('names the refusing agent in the failure copy rather than always saying Codex', async () => {
    // Only a definitive refusal reaches the failure copy.
    const client = clientReturning(SUPPORTED, rpcFail('', 'method_not_found'))
    await expect(launch(client, 'claude')).resolves.toEqual({
      kind: 'failed',
      message: 'Could not open Claude chat.'
    })
  })

  it('reports unsupported without creating a terminal when the structured path is unavailable', async () => {
    const client = clientReturning(rpcOk({ supported: false, reason: 'remote' }))
    await expect(launch(client)).resolves.toEqual({ kind: 'unsupported', reason: 'remote' })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('retries a transient unresolved worktree before deciding structured support', async () => {
    vi.useFakeTimers()
    const client = clientReturning(
      rpcFail('Selector not found', 'selector_not_found'),
      SUPPORTED,
      CREATED
    )

    try {
      const result = launch(client, 'claude')
      await vi.runAllTimersAsync()

      await expect(result).resolves.toMatchObject({ kind: 'created' })
      expect(methodsSent(client)).toEqual([
        'agentSession.createSupport',
        'agentSession.createSupport',
        'agentSession.create'
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry a support failure unrelated to worktree resolution', async () => {
    const client = clientReturning(rpcFail('Runtime busy', 'runtime_busy'))
    await expect(launch(client, 'claude')).resolves.toEqual({ kind: 'unsupported' })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'keeps an unknown create outcome distinct so callers do not create a duplicate terminal',
      responseLost()
    ],
    [
      'never creates a legacy sibling after an unclassified create exception',
      new Error('internal error after commit')
    ]
  ])('%s', async (_name, error) => {
    const client = throwingCreate(error)

    await expect(launch(client)).resolves.toMatchObject({ kind: 'unknown' })
    expect(methodsSent(client)).toEqual([
      'agentSession.createSupport',
      'agentSession.create',
      'agentSession.create'
    ])
    expect(client.sendRequest.mock.calls[1]?.[1]).toBe(client.sendRequest.mock.calls[2]?.[1])
  })

  it('keeps the outcome unknown when the idempotent retry cannot be sent', async () => {
    const client = throwingCreate(responseLost(), new Error('connection interrupted'))
    await expect(launch(client)).resolves.toMatchObject({ kind: 'unknown' })
  })

  it('treats malformed structured responses as unknown', async () => {
    const client = clientReturning(SUPPORTED, rpcOk({ ok: true, value: { sessionId: '' } }))
    await expect(launch(client)).resolves.toMatchObject({ kind: 'unknown' })
  })

  describe.each(['top-level', 'nested'])('%s refusal messages', (location) => {
    const refusalClient = (message: unknown) =>
      clientReturning(
        SUPPORTED,
        refusalAt(location, {
          code: 'method_not_found',
          ...(message === undefined ? {} : { message })
        })
      )

    it.each(
      [undefined, null, 42, false, { text: 'unavailable' }, ['unavailable']].map((message) => ({
        message
      }))
    )('keeps a malformed message $message unknown', async ({ message }) => {
      await expect(launch(refusalClient(message))).resolves.toMatchObject({ kind: 'unknown' })
    })

    it('preserves the fallback for an empty string message', async () => {
      await expect(launch(refusalClient(''))).resolves.toEqual({
        kind: 'failed',
        message: 'Could not open Codex chat.'
      })
    })
  })

  it.each([
    ['top-level', 'structured_agent_session_unsupported', 'failed'],
    ['top-level', 'method_not_found', 'failed'],
    ['top-level', 'agent_session_operation_unknown', 'unknown'],
    ['top-level', 'runtime_error', 'unknown'],
    ['top-level', 'future_unknown_code', 'unknown'],
    ['nested', 'structured_agent_session_unsupported', 'failed'],
    ['nested', 'agent_session_operation_unknown', 'unknown'],
    ['nested', 'agent_session_ownership_unknown', 'unknown'],
    ['nested', 'future_code', 'unknown']
  ])('reads a %s %s refusal as %s', async (location, code, kind) => {
    const message = 'structured create unavailable'
    const client = clientReturning(SUPPORTED, refusalAt(location, { code, message }))
    await expect(launch(client)).resolves.toEqual({ kind, message })
  })
})
