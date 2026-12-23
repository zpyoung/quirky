import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentSessionTurnRevertParams } from '../../../shared/rpc-contract/structured-agent-session-turn-revert-params'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock('./structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))

import {
  forkStructuredAgentSession,
  readStructuredAgentSessionTurnDiff,
  revertStructuredAgentSessionTurn
} from './structured-agent-session-v1-chat-client'

const target = { kind: 'local' } as const

describe('forkStructuredAgentSession', () => {
  beforeEach(() => {
    mocks.call.mockReset()
  })

  it('fences the write to the fence the host serves and unwraps the mutation reply', async () => {
    mocks.call.mockImplementation(async (_target: unknown, method: string) =>
      method === 'agentSession.history'
        ? { ok: true, page: { fence: 7 } }
        : { ok: true, replayed: false, fence: 7, value: { ok: true, sessionId: 'forked' } }
    )
    await expect(forkStructuredAgentSession(target, 's1', { fromItemId: 'i1' })).resolves.toEqual({
      ok: true,
      sessionId: 'forked'
    })
    const [, , params] = mocks.call.mock.calls[1] ?? []
    expect(params).toMatchObject({
      fromItemId: 'i1',
      envelope: { sessionId: 's1', expectedRuntimeFence: 7 }
    })
    expect(params.envelope.payloadFingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads a refusal or a thrown error as a failure the caller can word', async () => {
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'agentSession.history') {
        return { ok: true, page: { fence: 1 } }
      }
      return { ok: true, replayed: false, fence: 1, value: { ok: false, reason: 'busy' } }
    })
    await expect(forkStructuredAgentSession(target, 's1')).resolves.toEqual({
      ok: false,
      reason: 'busy'
    })
    mocks.call.mockRejectedValue(new Error('offline'))
    await expect(forkStructuredAgentSession(target, 's1')).resolves.toEqual({
      ok: false,
      reason: 'failed'
    })
  })
})

describe('readStructuredAgentSessionTurnDiff', () => {
  it('passes the host reason through and degrades an unreadable reply to failed', async () => {
    mocks.call.mockResolvedValueOnce({ ok: false, reason: 'gone' })
    await expect(readStructuredAgentSessionTurnDiff(target, 's1', 't1', 'a.ts')).resolves.toEqual({
      ok: false,
      reason: 'gone'
    })
    mocks.call.mockResolvedValueOnce({ nonsense: true })
    await expect(readStructuredAgentSessionTurnDiff(target, 's1', 't1', 'a.ts')).resolves.toEqual({
      ok: false,
      reason: 'failed'
    })
  })
})

describe('revertStructuredAgentSessionTurn', () => {
  const targets = [{ kind: 'delete-created', path: 'tmp.mjs' }] as const

  beforeEach(() => {
    mocks.call.mockReset()
  })

  function answerRevert(reply: unknown): void {
    mocks.call.mockImplementation(async (_target: unknown, method: string) =>
      method === 'agentSession.history' ? { ok: true, page: { fence: 4 } } : reply
    )
  }

  it('sends a fenced, fingerprinted request and unwraps the outcomes', async () => {
    const files = [{ path: 'tmp.mjs', state: 'reverted' }]
    answerRevert({ ok: true, replayed: false, fence: 4, value: { ok: true, files } })
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets])
    ).resolves.toEqual({ ok: true, files })
    const [, method, params] = mocks.call.mock.calls[1] ?? []
    expect(method).toBe('agentSession.turnRevert')
    expect(AgentSessionTurnRevertParams.safeParse(params).error?.issues).toBeUndefined()
    expect(params).toMatchObject({
      turnId: 't1',
      targets,
      envelope: { sessionId: 'session-1', expectedRuntimeFence: 4 }
    })
  })

  it('passes a refusal through with the files a failed write left different', async () => {
    answerRevert({ ok: false, reason: 'write-failed', differs: ['a.ts'] })
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets])
    ).resolves.toEqual({ ok: false, reason: 'write-failed', differs: ['a.ts'] })
  })

  it('reads a refusal the host spelled out as failed', async () => {
    answerRevert({ ok: false, refusal: { code: 'agent_session_conflict', message: 'held' } })
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets])
    ).resolves.toEqual({ ok: false, reason: 'failed' })
  })

  it.each([
    ['nothing', undefined],
    ['no reason', { ok: false }],
    ['no outcomes', { ok: true }],
    ['an unreadable value', { ok: true, replayed: false, fence: 4, value: { nonsense: true } }],
    [
      'a refusal that says the outcome is unknown',
      { ok: false, refusal: { code: 'agent_session_operation_unknown', message: 'lost' } }
    ]
  ])('leaves the outcome unconfirmed when the host answers with %s', async (_case, reply) => {
    answerRevert(reply)
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets])
    ).resolves.toEqual({ ok: false, reason: 'unconfirmed' })
  })

  it('says the outcome is unconfirmed once the request may have reached the host', async () => {
    mocks.call.mockRejectedValueOnce(new Error('offline'))
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets])
    ).resolves.toEqual({ ok: false, reason: 'failed' })
    expect(mocks.call).toHaveBeenCalledTimes(1)
    mocks.call.mockRejectedValue(new Error('timed out'))
    await expect(
      revertStructuredAgentSessionTurn(target, 'session-1', 't1', [...targets], 4)
    ).resolves.toEqual({ ok: false, reason: 'unconfirmed' })
  })
})
