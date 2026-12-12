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

import { publishChatWorkDetail, useChatWorkDetail } from './use-chat-work-detail'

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

  it('takes a Work detail saved on its host at once, without a remount or a second read', async () => {
    mocks.callRuntimeRpc.mockResolvedValueOnce(hostSays('compact'))
    const { result } = renderHook(() => useChatWorkDetail(SERVER))
    await waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(result.current).toBe('compact')

    act(() => publishChatWorkDetail('server-2', undefined, 'detailed'))
    // a save made under another pairing of this host is not this chat's host
    act(() => publishChatWorkDetail('server-1', 7, 'detailed'))
    expect(result.current).toBe('compact')

    act(() => publishChatWorkDetail('server-1', undefined, 'detailed'))
    expect(result.current).toBe('detailed')
    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('keeps a saved Work detail over a read sent before the save', async () => {
    let answer: (reply: unknown) => void = () => undefined
    mocks.callRuntimeRpc.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    const { result } = renderHook(() => useChatWorkDetail(SERVER))
    act(() => publishChatWorkDetail('server-1', undefined, 'detailed'))
    await act(async () => answer(hostSays('compact')))
    expect(result.current).toBe('detailed')
  })
})
