import { describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-session-view-reply-capabilities'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import { mountHook } from '../../test-support/mounted-react'
import type { RpcClient } from '../../transport/rpc-client'
import type { MobileStructuredAgentSessionArgs } from '../mobile-structured-agent-session-contract'
import { structuredAgentSessionHostSupport } from '../mobile-structured-agent-session-host-support'
import { useMobileDecisionHost } from './use-mobile-decision-host'

const REPLY = { viewId: 'view-1', expectedVersion: 3, actionId: 'keep', values: {} }
const ACCEPTED = {
  viewVersion: 3,
  messageId: 'op-1',
  actionId: 'keep',
  actionLabel: 'Keep it',
  fields: []
}
const SUPPORT = structuredAgentSessionHostSupport([
  AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY,
  AGENT_SESSION_VIEW_REPLIES_RUNTIME_CAPABILITY
])

function pairedHost(answer: () => unknown) {
  const sendRequest = vi.fn(async (_method: string, _params: unknown, _options: unknown) =>
    answer()
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an answer reaches only `sendRequest`.
  return { sendRequest, client: { sendRequest } as unknown as RpcClient }
}

function mountHost(client: RpcClient, overrides: Partial<MobileStructuredAgentSessionArgs> = {}) {
  const chat: MobileStructuredAgentSessionArgs = {
    client,
    sessionId: 's1',
    sourceIdentity: 'host-a\0workspace-a',
    enabled: true,
    connected: true,
    agent: 'claude',
    hostSupport: SUPPORT,
    onSendError: vi.fn(),
    ...overrides
  }
  return mountHook(
    (args: MobileStructuredAgentSessionArgs) =>
      useMobileDecisionHost(args, { fence: 7, submissions: [] }, null, false),
    chat
  )
}

describe('answering a decision over the paired connection', () => {
  it('asks the host that owns the chat, under the given operation id, without waiting to connect', async () => {
    const { client, sendRequest } = pairedHost(() => ({
      ok: true,
      result: { ok: true, reply: ACCEPTED, delivery: 'sent', replayed: false }
    }))
    const host = mountHost(client).current
    expect(host).toMatchObject({ hostKey: 'host-a\0workspace-a', sessionId: 's1' })

    const result = await host?.surface.answer?.(REPLY, 'op-1')

    expect(result).toMatchObject({ ok: true, reply: ACCEPTED })
    expect(sendRequest).toHaveBeenCalledExactlyOnceWith(
      'agentSession.view.reply',
      {
        ...REPLY,
        envelope: {
          sessionId: 's1',
          clientOperationId: 'op-1',
          expectedRuntimeFence: 7,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.view.reply',
            sessionId: 's1',
            fields: REPLY
          })
        }
      },
      expect.objectContaining({ failWhenDisconnected: true })
    )
  })

  it.each([
    ['the connection dropped', () => Promise.reject(new Error('Connection lost'))],
    [
      'the host cannot tell',
      () => ({ ok: true, result: { ok: false, reason: 'operation-unknown' } })
    ],
    ['the reply is not one this build reads', () => ({ ok: true, result: { ok: 'maybe' } })]
  ])('takes nothing as settled when %s', async (_label, answer) => {
    const host = mountHost(pairedHost(answer).client).current
    expect(await host?.surface.answer?.(REPLY, 'op-1')).toBeNull()
  })

  it('offers no answer while the host is away, the chat is hidden or the phone is unpaired', () => {
    const { client } = pairedHost(() => ({ ok: true, result: {} }))
    for (const gone of [{ connected: false }, { enabled: false }, { client: null }]) {
      expect(mountHost(client, gone).current?.surface.answer).toBeNull()
    }
  })

  it('offers an answer only where the host says it takes one', () => {
    const { client } = pairedHost(() => ({ ok: true, result: {} }))
    const support = (hostSupport: MobileStructuredAgentSessionArgs['hostSupport']) =>
      mountHost(client, { hostSupport }).current?.surface.support
    expect(support(null)).toBe('unknown')
    expect(
      support(
        structuredAgentSessionHostSupport([AGENT_SESSION_INTERACTIVE_VIEWS_RUNTIME_CAPABILITY])
      )
    ).toBe('unsupported')
    expect(support(SUPPORT)).toBe('supported')
  })
})
