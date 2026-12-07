// @vitest-environment happy-dom

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

const callStructuredAgentSession = vi.fn()
vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: (...args: unknown[]) => callStructuredAgentSession(...args)
}))

import { usePeerSession } from './use-peer-session'

const target: RuntimeClientTarget = { kind: 'environment', environmentId: 'local' }
const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }

beforeEach(() => {
  callStructuredAgentSession.mockReset()
})

describe('usePeerSession', () => {
  it("re-reads a visible live peer when the host's stamp moves, so a lead's Start fresh shows", async () => {
    callStructuredAgentSession
      .mockResolvedValueOnce({ peer })
      .mockResolvedValueOnce({ peer: { ...peer, retired: true } })
    const { result, rerender } = renderHook(
      ({ stamp }) => usePeerSession(target, 'peer-session', true, true, stamp),
      { initialProps: { stamp: '||' } }
    )
    await waitFor(() => expect(result.current.peer).toEqual(peer))

    rerender({ stamp: '||1700' })

    await waitFor(() => expect(result.current.peer?.retired).toBe(true))
    expect(callStructuredAgentSession).toHaveBeenCalledTimes(2)
  })

  it('leaves a chat that is no peer alone when its stamp moves', async () => {
    callStructuredAgentSession.mockResolvedValue({ peer: null })
    const { result, rerender } = renderHook(
      ({ stamp }) => usePeerSession(target, 'lead', true, true, stamp),
      { initialProps: { stamp: 'opus|default|' } }
    )
    await waitFor(() => expect(result.current.peer).toBeNull())

    await act(async () => rerender({ stamp: 'sonnet|default|' }))

    expect(callStructuredAgentSession).toHaveBeenCalledTimes(1)
  })
})
