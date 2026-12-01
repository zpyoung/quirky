import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))

vi.mock('./structured-agent-session-client', () => ({
  callStructuredAgentSession: mocks.call
}))

import { switchStructuredAgentSessionHarness } from './structured-agent-session-switch-client'

const target = { kind: 'local' } as const
const params = { agent: 'codex', interrupt: 'none', carryPrompts: false } as const

function answer(history: unknown, switchReply: unknown): void {
  mocks.call.mockImplementation(async (_target: unknown, method: string) =>
    method === 'agentSession.history' ? history : switchReply
  )
}

describe('switchStructuredAgentSessionHarness', () => {
  beforeEach(() => {
    mocks.call.mockReset()
  })

  it('fences the write to the fence the host serves and returns the switched result', async () => {
    answer(
      { ok: true, page: { fence: 7 } },
      {
        ok: true,
        replayed: false,
        fence: 7,
        value: {
          status: 'switched',
          segmentId: 'seg-2',
          resumed: false,
          permission: { from: 'accept-edits', to: 'ask' },
          switchItemId: 'item-9'
        }
      }
    )
    await expect(
      switchStructuredAgentSessionHarness(target, 's1', { ...params, options: { model: 'gpt-6' } })
    ).resolves.toEqual({
      status: 'switched',
      segmentId: 'seg-2',
      resumed: false,
      permission: { from: 'accept-edits', to: 'ask' },
      switchItemId: 'item-9'
    })
    const [, method, sent] = mocks.call.mock.calls[1] ?? []
    expect(method).toBe('agentSession.switchHarness')
    expect(sent).toMatchObject({
      agent: 'codex',
      options: { model: 'gpt-6' },
      interrupt: 'none',
      carryPrompts: false,
      envelope: { sessionId: 's1', expectedRuntimeFence: 7 }
    })
    expect(sent.envelope.payloadFingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads a bare result the same as one inside the mutation envelope', async () => {
    answer(
      { ok: true, page: { fence: 1 } },
      { status: 'busy', turnRunning: true, background: [], pendingPrompts: [] }
    )
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'busy',
      turnRunning: true,
      background: [],
      pendingPrompts: []
    })
  })

  it('passes a refusal through with its reason', async () => {
    answer(
      { ok: true, page: { fence: 1 } },
      { ok: true, replayed: false, fence: 1, value: { status: 'refused', reason: 'not-signed-in' } }
    )
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'refused',
      reason: 'not-signed-in'
    })
  })

  it('reads a mutation refusal as a start failure carrying its code', async () => {
    answer({ ok: true, page: { fence: 1 } }, { ok: false, refusal: { code: 'stale_fence' } })
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'refused',
      reason: 'start-failed',
      detail: 'stale_fence'
    })
  })

  it('reads a switch call that throws or a reply it cannot read as an unknown outcome', async () => {
    mocks.call.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'agentSession.history') {
        return { ok: true, page: { fence: 1 } }
      }
      throw new Error('timed out')
    })
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'unknown'
    })
    answer({ ok: true, page: { fence: 1 } }, { nonsense: true })
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'unknown'
    })
    answer({ ok: true, page: { fence: 1 } }, undefined)
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'unknown'
    })
  })

  it('reads a failure before the switch request as a start failure, since nothing was sent', async () => {
    mocks.call.mockRejectedValue(new Error('offline'))
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toEqual({
      status: 'refused',
      reason: 'start-failed',
      detail: 'offline'
    })
    expect(mocks.call).toHaveBeenCalledTimes(1)
  })

  it('refuses without calling the switch when the session has no fence yet', async () => {
    answer({ ok: true, page: {} }, undefined)
    await expect(switchStructuredAgentSessionHarness(target, 's1', params)).resolves.toMatchObject({
      status: 'refused',
      reason: 'session-not-found'
    })
    expect(mocks.call).toHaveBeenCalledTimes(1)
  })
})
