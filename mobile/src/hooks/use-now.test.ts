import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const appState = vi.hoisted(() => ({
  current: 'active',
  listener: null as ((nextState: string) => void) | null,
  remove: vi.fn()
}))

vi.mock('react-native', () => ({
  AppState: {
    get currentState(): string {
      return appState.current
    },
    addEventListener: (_event: string, listener: (nextState: string) => void) => {
      appState.listener = listener
      return { remove: appState.remove }
    }
  }
}))

import { mountHook } from '../test-support/mounted-react'
import { useNow, useSharedNow } from './use-now'

afterEach(() => {
  vi.useRealTimers()
})

function startClock(): void {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  appState.current = 'active'
}

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })

describe('useSharedNow', () => {
  const mountSharedNow = () => mountHook(() => useSharedNow(1_000), undefined)

  it('shows the current time when remounted soon after the last reader unmounted', () => {
    startClock()
    mountSharedNow().unmount()

    vi.setSystemTime(1_500)
    expect(mountSharedNow().current).toBe(1_500)
  })
})

describe('useNow', () => {
  const mountNow = () =>
    mountHook(({ enabled }: { enabled: boolean }) => useNow(1_000, enabled), { enabled: true })

  function changeAppState(nextState: string): void {
    act(() => {
      appState.current = nextState
      appState.listener?.(nextState)
    })
  }

  beforeEach(() => {
    startClock()
    appState.listener = null
    appState.remove.mockClear()
  })

  it('ticks while active, pauses in the background, and refreshes immediately on resume', () => {
    const now = mountNow()
    expect(now.current).toBe(1_000)

    advance(1_000)
    expect(now.current).toBe(2_000)

    changeAppState('background')
    advance(5_000)
    expect(now.current).toBe(2_000)

    changeAppState('active')
    expect(now.current).toBe(7_000)

    advance(1_000)
    expect(now.current).toBe(8_000)
  })

  it('stops while disabled and refreshes immediately when re-enabled', () => {
    const now = mountNow()
    now.rerender({ enabled: false })
    advance(5_000)
    expect(now.current).toBe(1_000)

    now.rerender({ enabled: true })
    expect(now.current).toBe(6_000)
  })

  it('removes the shared AppState listener after the last caller unmounts', () => {
    mountNow().unmount()

    expect(appState.remove).toHaveBeenCalledTimes(1)
  })
})
