// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'

const callStructuredAgentSession = vi.fn()
vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callStructuredAgentSession(...args)
}))
const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }))

import { useBrainstorm } from './use-brainstorm'

const target: RuntimeClientTarget = { kind: 'local' }

function renderBrainstorm(fence: number | null) {
  return renderHook(
    ({ current }) =>
      useBrainstorm({
        sessionId: 'chat-1',
        target,
        agent: 'claude',
        journalItems: [],
        fence: current,
        agentLabel: 'Claude'
      }),
    { initialProps: { current: fence } }
  )
}

beforeEach(() => {
  callStructuredAgentSession.mockReset()
  toastError.mockReset()
})

describe('useBrainstorm start', () => {
  // the host answers brainstorm methods with the value itself, not a mutation envelope
  it('reports a start the host took, from its bare reply', async () => {
    callStructuredAgentSession.mockResolvedValue({ brainstormId: 'b-1' })
    const { result } = renderBrainstorm(1)

    let started: boolean | undefined
    await act(async () => {
      started = await result.current.actions.start('a tiny todo app')
    })

    expect(started).toBe(true)
    expect(toastError).not.toHaveBeenCalled()
    expect(callStructuredAgentSession).toHaveBeenCalledWith(
      target,
      'agentSession.brainstorm.start',
      expect.objectContaining({
        idea: 'a tiny todo app',
        envelope: expect.objectContaining({ sessionId: 'chat-1', expectedRuntimeFence: 1 })
      })
    )
  })

  // a start changes the chat's permission mode, which evicts the agent and moves the fence
  it('keeps the reply of a start that moved the fence while it ran', async () => {
    let answer: (value: unknown) => void = () => {}
    callStructuredAgentSession.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    const { result, rerender } = renderBrainstorm(1)

    let pending: Promise<boolean> = Promise.resolve(false)
    act(() => {
      pending = result.current.actions.start('a tiny todo app')
    })
    rerender({ current: 3 })
    answer({ brainstormId: 'b-1' })

    await expect(pending).resolves.toBe(true)
  })

  it('says why when the host refuses, and reports the start as not taken', async () => {
    callStructuredAgentSession.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'r',
        ok: false,
        error: { code: 'already-active', message: 'A brainstorm is already running.' }
      })
    )
    const { result } = renderBrainstorm(1)

    let started: boolean | undefined
    await act(async () => {
      started = await result.current.actions.start('a tiny todo app')
    })

    expect(started).toBe(false)
    expect(toastError).toHaveBeenCalledOnce()
  })

  it('says the chat is still starting instead of dropping a start with no fence', async () => {
    const { result } = renderBrainstorm(null)

    let started: boolean | undefined
    await act(async () => {
      started = await result.current.actions.start('a tiny todo app')
    })

    expect(started).toBe(false)
    expect(callStructuredAgentSession).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledOnce()
  })
})
