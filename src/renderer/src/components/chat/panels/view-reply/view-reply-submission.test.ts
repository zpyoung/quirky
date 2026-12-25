import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { AgentSessionViewReplyParams } from '../../../../../../shared/rpc-contract/agent-session-view-reply-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/structured-agent-session-mutation'
import { viewAnswererFor } from './view-reply-submission'

const call = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/structured-agent-session-client', () => ({ callStructuredAgentSession: call }))

const TARGET = { kind: 'environment', environmentId: 'studio' } as const
const OPERATION_ID = '1766620800000-0123456789abcdef0123456789abcdef'
const REPLY = { viewId: 'view-1', expectedVersion: 3, actionId: 'save', values: { days: 2 } }
const answer = () => viewAnswererFor(TARGET, 'session-1', 7)(REPLY, OPERATION_ID)

function rpcError(code: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: 'call',
    ok: false,
    error: { code, message: code },
    _meta: { runtimeId: 'runtime-1' }
  })
}

// Vitest calls a function that a hook returns, so the mock must not be returned.
beforeEach(() => {
  call.mockReset()
})

describe('viewAnswererFor', () => {
  it('asks the owning host with the operation id it was given', async () => {
    const accepted = {
      ok: true,
      replayed: false,
      delivery: 'sending',
      reply: {
        viewVersion: 3,
        messageId: OPERATION_ID,
        actionId: 'save',
        actionLabel: 'Save',
        fields: []
      }
    }
    call.mockResolvedValue(accepted)

    expect(await answer()).toEqual(accepted)
    const [target, method, params] = call.mock.calls[0] ?? []
    expect(target).toBe(TARGET)
    expect(method).toBe('agentSession.view.reply')
    expect(AgentSessionViewReplyParams.parse(params)).toEqual({
      ...REPLY,
      envelope: {
        sessionId: 'session-1',
        clientOperationId: OPERATION_ID,
        expectedRuntimeFence: 7,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.view.reply',
          sessionId: 'session-1',
          fields: REPLY
        })
      }
    })
  })

  it.each([
    ['a lost connection', () => Promise.reject(new Error('socket closed'))],
    ['an error inside the method', () => Promise.reject(rpcError('runtime_error'))],
    [
      'an operation the host cannot account for',
      async () => ({ ok: false, reason: 'operation-unknown' })
    ],
    ['an unreadable result', async () => ({ ok: true })]
  ])('leaves %s unconfirmed', async (_label, reply) => {
    call.mockImplementation(reply)
    expect(await answer()).toBeNull()
  })

  it('reports a call the host turned away before running it', async () => {
    call.mockRejectedValue(rpcError('unauthorized'))
    expect(await answer()).toMatchObject({ ok: false, reason: 'session-refused' })
  })
})
