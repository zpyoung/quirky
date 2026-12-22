import { useState } from 'react'
import { act } from 'react-test-renderer'
import { reanimatedStub } from '../test-support/native-module-stubs'

type Timing = {
  to: number
  duration: number | undefined
  callback?: (finished: boolean) => void
}

type DrawerAnimations = {
  running: Timing[]
  /** Every `withTiming` call. */
  timings: { to: number; duration: number | undefined }[]
  /** Every shared-value write, animated or direct. */
  writes: number[]
}

export const drawerAnimations: DrawerAnimations = { running: [], timings: [], writes: [] }

export function resetDrawerAnimations(): void {
  drawerAnimations.running = []
  drawerAnimations.timings.length = 0
  drawerAnimations.writes.length = 0
}

export function finishDrawerAnimations(): void {
  const finishing = drawerAnimations.running
  drawerAnimations.running = []
  act(() => {
    for (const animation of finishing) {
      animation.callback?.(true)
    }
  })
}

// Models Reanimated's contract: assigning a new value cancels the running animation,
// whose callback then gets finished=false.
function sharedValue(initial: number) {
  let value = initial
  let current: Timing | null = null
  return {
    get value() {
      return value
    },
    set value(next: number | Timing) {
      if (current && drawerAnimations.running.includes(current)) {
        const cancelled = current
        drawerAnimations.running = drawerAnimations.running.filter((entry) => entry !== cancelled)
        cancelled.callback?.(false)
      }
      current = typeof next === 'number' ? null : next
      value = typeof next === 'number' ? next : next.to
      if (current) {
        drawerAnimations.running.push(current)
      }
      drawerAnimations.writes.push(value)
    }
  }
}

export function drawerReanimatedStub(): Record<string, unknown> {
  return {
    ...reanimatedStub(),
    useSharedValue: (initial: number) => useState(() => sharedValue(initial))[0],
    withTiming: (
      to: number,
      config?: { duration?: number },
      callback?: (finished: boolean) => void
    ): Timing => {
      drawerAnimations.timings.push({ to, duration: config?.duration })
      return { to, duration: config?.duration, callback }
    }
  }
}
