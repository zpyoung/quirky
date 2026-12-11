// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { projectHostOwnedSettings } from '../../../../shared/host-owned-settings'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useHostOwnedSettings } from './use-host-owned-settings'

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))

const base = projectHostOwnedSettings(undefined)
const target = { kind: 'environment', environmentId: 'paired-host' } as const
const args = {
  target,
  localSettings: getDefaultSettings('/Users/test'),
  updateLocalSettings: () => {},
  hostName: 'Paired host'
}

describe('useHostOwnedSettings', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.mocked(callRuntimeRpc).mockReset().mockResolvedValue({ settings: base })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('refreshes a setting changed by another client without remounting', async () => {
    const { result } = renderHook(() => useHostOwnedSettings(args))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.settings).toMatchObject({
      state: 'ready',
      values: { nestWorkspaces: true }
    })

    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: { ...base, nestWorkspaces: false } })
    await act(() => vi.advanceTimersByTimeAsync(15_000))
    expect(result.current.settings).toMatchObject({
      state: 'ready',
      values: { nestWorkspaces: false }
    })
  })

  it('does not replace a saved edit with a refresh that started before it', async () => {
    const { result } = renderHook(() => useHostOwnedSettings(args))
    await act(() => vi.advanceTimersByTimeAsync(0))
    const refreshing = Promise.withResolvers<{ settings: typeof base }>()
    vi.mocked(callRuntimeRpc).mockReturnValueOnce(refreshing.promise)
    await act(() => vi.advanceTimersByTimeAsync(15_000))

    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: { ...base, nestWorkspaces: false } })
    await act(() => result.current.update({ nestWorkspaces: false }))
    await act(async () => {
      refreshing.resolve({ settings: base })
    })

    expect(result.current.settings).toMatchObject({
      state: 'ready',
      values: { nestWorkspaces: false }
    })
  })
})
