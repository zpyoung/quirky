// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  contactListeners: [] as (() => void)[]
}))

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/store', () => {
  const state = { settings: null, runtimeEnvironments: [] }
  const useAppStore = (select: (s: typeof state) => unknown) => select(state)
  useAppStore.getState = () => state
  return { useAppStore }
})
vi.mock('@/runtime/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (_id: string, listener: () => void) => {
    mocks.contactListeners.push(listener)
    return () => undefined
  }
}))

import { useChatWorkDetail } from './use-chat-work-detail'

const SERVER = { kind: 'environment', environmentId: 'server-1' } as const

const hostSays = (value: string) => ({ settings: { nativeChatWorkDetail: value } })

function regainContact(): void {
  act(() => mocks.contactListeners.forEach((listener) => listener()))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.contactListeners.length = 0
})

describe("a server chat's Work detail", () => {
  it('reads the host again when contact returns', async () => {
    mocks.callRuntimeRpc.mockResolvedValueOnce(hostSays('detailed'))
    const { result } = renderHook(() => useChatWorkDetail(SERVER))
    await waitFor(() => expect(result.current).toBe('detailed'))

    mocks.callRuntimeRpc.mockResolvedValueOnce(hostSays('compact'))
    regainContact()
    await waitFor(() => expect(result.current).toBe('compact'))
  })

  it("keeps the host's last value when the read after a reconnect fails", async () => {
    mocks.callRuntimeRpc.mockResolvedValueOnce(hostSays('detailed'))
    const { result } = renderHook(() => useChatWorkDetail(SERVER))
    await waitFor(() => expect(result.current).toBe('detailed'))

    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('timed out'))
    regainContact()
    await waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(result.current).toBe('detailed')
  })
})
