// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import { projectHostOwnedSettings } from '../../../../shared/host-owned-settings'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { invalidateRuntimeHostSettings } from '@/runtime/runtime-client-events'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { useHostOwnedSettings } from './use-host-owned-settings'

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))

const base = projectHostOwnedSettings(undefined)
const initial = useAppStore.getState()
const runtimeId = 'scratch-owner'
const owner = {
  id: 'paired-host',
  name: 'Paired host',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  pairingRevision: 1,
  runtimeId,
  endpoints: [
    {
      id: 'scratch',
      kind: 'websocket',
      label: 'Scratch',
      endpoint: 'ws://scratch.invalid'
    } as const
  ],
  preferredEndpointId: 'scratch'
}
const target = { kind: 'environment', environmentId: 'paired-host' } as const
const args = {
  target,
  localSettings: getDefaultSettings('/Users/test'),
  updateLocalSettings: vi.fn(),
  hostName: 'Paired host'
}

describe('useHostOwnedSettings', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useAppStore.setState({
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironments: [owner],
      runtimeStatusByEnvironmentId: new Map([
        [
          owner.id,
          { checkedAt: 1, status: createCompatibleRuntimeStatusResponse(runtimeId).result }
        ]
      ])
    })
    args.updateLocalSettings.mockClear()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.mocked(callRuntimeRpc).mockReset().mockResolvedValue({ settings: base })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('coalesces owner invalidations during a read and does not poll', async () => {
    const { result } = renderHook(() => useHostOwnedSettings(args))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.settings).toMatchObject({
      state: 'ready',
      values: { nestWorkspaces: true }
    })

    const firstRead = Promise.withResolvers<{ settings: typeof base }>()
    vi.mocked(callRuntimeRpc).mockReturnValueOnce(firstRead.promise)
    await act(async () => {
      invalidateRuntimeHostSettings(owner.id)
      invalidateRuntimeHostSettings(owner.id)
      invalidateRuntimeHostSettings(owner.id)
    })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: { ...base, nestWorkspaces: false } })
    await act(async () => firstRead.resolve({ settings: base }))
    expect(result.current.settings).toMatchObject({
      state: 'ready',
      values: { nestWorkspaces: false }
    })
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(callRuntimeRpc).toHaveBeenCalledTimes(3)
  })

  it('does not replace a saved edit with a refresh that started before it', async () => {
    const { result } = renderHook(() => useHostOwnedSettings(args))
    await act(() => vi.advanceTimersByTimeAsync(0))
    const refreshing = Promise.withResolvers<{ settings: typeof base }>()
    vi.mocked(callRuntimeRpc).mockReturnValueOnce(refreshing.promise)
    await act(async () => invalidateRuntimeHostSettings(owner.id))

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

  it.each(['same-ID re-pair', 'same-pairing runtime restart'] as const)(
    'retires the read, borrowed write and late write reply after a %s',
    async (replacement) => {
      const { result } = renderHook(() => useHostOwnedSettings(args))
      await act(() => vi.advanceTimersByTimeAsync(0))
      const retiredUpdate = result.current.update
      const oldRead = Promise.withResolvers<{ settings: typeof base }>()
      const oldWrite = Promise.withResolvers<{ settings: typeof base }>()
      const nextRead = Promise.withResolvers<{ settings: typeof base }>()
      const rpc = vi.mocked(callRuntimeRpc)
      rpc.mockReturnValueOnce(oldRead.promise)
      await act(async () => invalidateRuntimeHostSettings(owner.id))
      rpc.mockReturnValueOnce(oldWrite.promise)
      let save: Promise<void> = Promise.resolve()
      act(() => {
        save = retiredUpdate({ nestWorkspaces: true })
      })
      const retiredSend = rpc.mock.lastCall?.[3]?.beforeSend
      const revision = replacement === 'same-ID re-pair' ? 2 : 1
      rpc.mockReturnValueOnce(nextRead.promise)
      act(() => {
        useAppStore.setState({
          runtimeEnvironments: [{ ...owner, pairingRevision: revision }],
          runtimeStatusByEnvironmentId: new Map([
            [
              owner.id,
              {
                checkedAt: 2,
                status: createCompatibleRuntimeStatusResponse('replacement-owner').result
              }
            ]
          ])
        })
      })
      expect(result.current.settings.state).toBe('loading')
      expect(retiredSend).toThrow('Settings host changed')
      await act(() => retiredUpdate({ nestWorkspaces: true }))
      expect(rpc.mock.lastCall).toEqual([
        target,
        'settings.get',
        undefined,
        expect.objectContaining({
          expectedEnvironmentPairingRevision: revision,
          expectedEnvironmentRuntimeId: 'replacement-owner'
        })
      ])
      await act(async () => {
        nextRead.resolve({ settings: { ...base, nestWorkspaces: false } })
        oldRead.resolve({ settings: base })
        oldWrite.resolve({ settings: base })
        await save
      })
      expect(result.current.settings).toMatchObject({
        state: 'ready',
        values: { nestWorkspaces: false }
      })
      expect(args.updateLocalSettings).not.toHaveBeenCalled()
    }
  )

  it('keeps a legacy reply unsupported and does not turn a removed host into this Mac', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: { unrelated: true } })
    const { result } = renderHook(() => useHostOwnedSettings(args))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(result.current.settings.state).toBe('unsupported')
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(result.current.settings.state).toBe('unsupported')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)

    act(() => useAppStore.setState({ runtimeEnvironments: [] }))
    await act(() => result.current.update({ nestWorkspaces: false }))
    expect(result.current.settings.state).toBe('error')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
    expect(args.updateLocalSettings).not.toHaveBeenCalled()
  })
})
