import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHook, type MountedHook } from '../test-support/mounted-react'
import { FONT_SCALE_STEP, quantizeFontScale } from './mobile-native-chat-message-text'

const handlers: { start?: () => void; update?: (e: { scale: number }) => void } = {}

vi.mock('react-native-gesture-handler', () => {
  const pinch = {
    runOnJS: () => pinch,
    onStart: (cb: () => void) => {
      handlers.start = cb
      return pinch
    },
    onUpdate: (cb: (e: { scale: number }) => void) => {
      handlers.update = cb
      return pinch
    }
  }
  return {
    Gesture: { Simultaneous: (...g: unknown[]) => g, Native: () => ({}), Pinch: () => pinch }
  }
})

import { useMobileNativeChatPinchGesture } from './use-mobile-native-chat-pinch-gesture'

describe('quantizeFontScale', () => {
  it('snaps to the commit step and stays inside the supported range', () => {
    const inputs = [1, 1.01, 1.024, 1.03, 5, 0.1, Number.NaN]
    expect(inputs.map((scale) => quantizeFontScale(scale))).toEqual([1, 1, 1, 1.05, 1.8, 0.8, 1])
  })

  it('collapses a full-range pinch to at most one commit per step', () => {
    const committed = new Set<number>()
    for (let i = 0; i <= 600; i++) {
      committed.add(quantizeFontScale(0.7 + i * 0.002))
    }
    expect(committed.size).toBeLessThanOrEqual(Math.round(1 / FONT_SCALE_STEP) + 1)
  })
})

describe('useMobileNativeChatPinchGesture', () => {
  let hook: MountedHook<void, number>

  beforeEach(() => {
    hook = mountHook<void, number>(() => useMobileNativeChatPinchGesture().fontScale, undefined)
  })

  // Each committed value re-measures every message, which can drop the tail of a long one.
  it('commits nothing for gesture noise the user cannot see', () => {
    act(() => handlers.start?.())
    for (const scale of [1.001, 0.995, 1.008, 1.02, 0.982]) {
      act(() => handlers.update?.({ scale }))
    }
    expect(hook.current).toBe(1)
  })

  it('commits a real pinch, on the step grid', () => {
    act(() => handlers.start?.())
    act(() => handlers.update?.({ scale: 1.34 }))
    expect(hook.current).toBe(1.35)
    act(() => handlers.update?.({ scale: 1.37 }))
    expect(hook.current).toBe(1.35)
    act(() => handlers.update?.({ scale: 1.42 }))
    expect(hook.current).toBe(1.4)
  })
})
