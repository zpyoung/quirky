import AsyncStorage from '@react-native-async-storage/async-storage'
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { saveCustomKeys, type CustomKey } from '../terminal/terminal-custom-keys'
import { useMobileSessionLifecycle } from './use-mobile-session-lifecycle'

const focusEffects = vi.hoisted(() => ({
  callbacks: new Map<() => void | (() => void), void | (() => void)>(),
  appStateListeners: new Set<(state: string) => void>()
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    currentState: 'active',
    addEventListener: (_event: string, listener: (state: string) => void) => {
      focusEffects.appStateListeners.add(listener)
      return {
        remove: () => {
          focusEffects.appStateListeners.delete(listener)
        }
      }
    }
  }
}))
vi.mock('expo-router', async () => {
  const React = await import('react')
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => {
        const cleanup = effect()
        focusEffects.callbacks.set(effect, cleanup)
        return () => {
          focusEffects.callbacks.get(effect)?.()
          focusEffects.callbacks.delete(effect)
        }
      }, [effect])
    }
  }
})
vi.mock('../transport/host-store', () => ({ loadHosts: vi.fn().mockResolvedValue([]) }))
vi.mock('../terminal/terminal-foreground-recovery', () => ({
  recoverActiveTerminalAfterForeground: vi.fn(() => 'recovered'),
  shouldRecoverTerminalOnAppStateChange: vi.fn(() => false)
}))

function refocus() {
  act(() => {
    for (const [effect, cleanup] of focusEffects.callbacks) {
      cleanup?.()
      focusEffects.callbacks.set(effect, effect())
    }
  })
}

function sessionScope() {
  const customKeys: CustomKey[] = []
  return {
    hostId: 'host',
    connState: 'connecting',
    customKeys,
    setCustomKeys: vi.fn(),
    setVisibleBuiltInIds: vi.fn(),
    setHostEndpoint: vi.fn(),
    connStateRef: { current: 'connecting' },
    terminalRefs: { current: new Map() },
    initializedHandlesRef: { current: new Set() },
    activeHandleRef: { current: null },
    scheduleDelayedAction: vi.fn(),
    unsubscribeTerminal: vi.fn(),
    subscribeToTerminal: vi.fn()
  }
}

beforeEach(() => {
  focusEffects.callbacks.clear()
  focusEffects.appStateListeners.clear()
  vi.mocked(AsyncStorage.getItem).mockReset().mockResolvedValue(null)
  vi.mocked(AsyncStorage.setItem).mockReset().mockResolvedValue(undefined)
})

describe('session custom shortcuts after saved settings change', () => {
  const oldKey = { id: 'old', label: 'Old', bytes: 'old', enter: false }
  const newKey = { id: 'new', label: 'New', bytes: 'new\r', enter: false }
  const otherKey = { id: 'other', label: 'Other', bytes: 'other', enter: false }

  function storeCustomKeys(read: () => Promise<string | null>) {
    vi.mocked(AsyncStorage.getItem).mockImplementation((key) =>
      key === 'quirky:custom-accessory-keys' ? read() : Promise.resolve(null)
    )
  }

  async function mountWithKeys(keys: CustomKey[]) {
    storeCustomKeys(async () => JSON.stringify(keys))
    const scope = sessionScope()
    const hook = await mountHookAsync(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lifecycle reads only the supplied session members.
      () => useMobileSessionLifecycle(scope as never),
      undefined
    )
    scope.customKeys = keys
    await hook.rerenderAsync(undefined)
    scope.setCustomKeys.mockClear()
    return { scope, rerender: () => hook.rerenderAsync(undefined) }
  }

  it('rereads saved shortcuts on focus and on foreground', async () => {
    const { scope } = await mountWithKeys([oldKey])
    storeCustomKeys(async () => JSON.stringify([otherKey]))
    await act(async () => refocus())
    expect(scope.setCustomKeys).toHaveBeenLastCalledWith([otherKey])
    storeCustomKeys(async () => JSON.stringify([newKey]))
    await act(async () => {
      for (const listener of focusEffects.appStateListeners) {
        listener('active')
      }
    })
    expect(scope.setCustomKeys).toHaveBeenLastCalledWith([newKey])
  })

  it('keeps the live shortcuts when the refresh read fails', async () => {
    const { scope } = await mountWithKeys([oldKey])
    storeCustomKeys(() => Promise.reject(new Error('storage unavailable')))
    await act(async () => refocus())
    expect(scope.setCustomKeys).toHaveBeenCalledTimes(1)
    expect(scope.setCustomKeys).toHaveBeenLastCalledWith(scope.customKeys)
  })

  it('keeps a newer in-session edit when an older focus read settles', async () => {
    const { scope, rerender } = await mountWithKeys([oldKey])
    const read = deferredPromise<string | null>()
    storeCustomKeys(() => read.promise)
    refocus()
    scope.customKeys = [newKey]
    await rerender()
    await act(async () => read.resolve(JSON.stringify([oldKey])))
    expect(scope.setCustomKeys).not.toHaveBeenCalled()
  })

  it('ends on the last queued Settings write when focus reads between writes', async () => {
    const { scope } = await mountWithKeys([oldKey])
    let stored = JSON.stringify([oldKey])
    vi.mocked(AsyncStorage.setItem).mockImplementation(async (_key, value) => {
      stored = value
    })
    const intermediateRead = deferredPromise<string | null>()
    let focusRead = true
    storeCustomKeys(async () => {
      if (focusRead) {
        focusRead = false
        return intermediateRead.promise
      }
      return stored
    })
    refocus()
    await act(async () => {
      await saveCustomKeys([otherKey])
      intermediateRead.resolve(stored)
      await saveCustomKeys([otherKey, newKey])
    })
    expect(scope.setCustomKeys).toHaveBeenLastCalledWith([otherKey, newKey])
  })
})
