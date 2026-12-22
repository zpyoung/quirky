import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (event: { endCoordinates: { height: number }; duration: number }) => void

type KeyboardHarness = {
  listeners: Map<string, Listener>
  removed: string[]
  platform: 'ios' | 'android'
  /** Every call, not the surviving subscriptions: a hook that subscribes and unsubscribes still
   *  costs a phone a render per keyboard event, which `listeners.size` alone would not show. */
  addListenerCalls: number
  /** What `Keyboard.metrics()` answers. */
  metrics: { height: number } | undefined
}

const keyboard = vi.hoisted((): KeyboardHarness => ({
  listeners: new Map(),
  removed: [],
  platform: 'ios',
  addListenerCalls: 0,
  metrics: undefined
}))

vi.mock('react-native', () => ({
  Keyboard: {
    metrics: () => keyboard.metrics,
    addListener: (name: string, listener: Listener) => {
      keyboard.addListenerCalls += 1
      keyboard.listeners.set(name, listener)
      return {
        remove: () => {
          keyboard.removed.push(name)
          keyboard.listeners.delete(name)
        }
      }
    }
  },
  Platform: {
    get OS() {
      return keyboard.platform
    }
  }
}))

import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard,
  useKeyboardOcclusion,
  useSoftKeyboard
} from './keyboard-occlusion'
import { mountHookAsync } from '../test-support/mounted-react'

const occlusion = () => mountHookAsync(() => useKeyboardOcclusion(), undefined)
const softKeyboard = () => mountHookAsync(() => useSoftKeyboard(), undefined)

const show = (height: number, duration = 0) =>
  act(async () => {
    keyboard.listeners.get('keyboardWillShow')?.({ endCoordinates: { height }, duration })
  })
const hide = (duration = 0) =>
  act(async () => {
    keyboard.listeners.get('keyboardWillHide')?.({ endCoordinates: { height: 0 }, duration })
  })

describe('the keyboard the phone reports', () => {
  beforeEach(() => {
    keyboard.listeners.clear()
    keyboard.removed.length = 0
    keyboard.platform = 'ios'
    keyboard.addListenerCalls = 0
    keyboard.metrics = undefined
  })

  it('animates with the keyboard on iOS and after it on Android', async () => {
    await occlusion()
    expect([...keyboard.listeners.keys()].sort()).toEqual(['keyboardWillHide', 'keyboardWillShow'])

    keyboard.platform = 'android'
    keyboard.listeners.clear()
    await occlusion()
    expect([...keyboard.listeners.keys()].sort()).toEqual(['keyboardDidHide', 'keyboardDidShow'])
  })

  it('lifts by the height the event carries and drops back on hide', async () => {
    const hook = await occlusion()
    await show(336, 250)
    expect(hook.current).toBe(336)
    await hide()
    expect(hook.current).toBe(0)
  })

  it('never reports a negative height, whatever the event says', async () => {
    const hook = await occlusion()
    await show(-10)
    expect(hook.current).toBe(0)
  })

  it('removes both listeners on unmount', async () => {
    const hook = await occlusion()
    hook.unmount()
    expect(keyboard.removed.sort()).toEqual(['keyboardWillHide', 'keyboardWillShow'])
  })

  it('answers both facts from one subscription, so a screen wanting each pays for one', async () => {
    const hook = await softKeyboard()
    expect(keyboard.addListenerCalls).toBe(2)
    await show(336, 250)
    expect(hook.current).toEqual({ height: 336, visible: true })
    await hide()
    expect(hook.current).toEqual({ height: 0, visible: false })
  })

  it('calls a keyboard that reports no height open anyway, because the event is the fact', async () => {
    const hook = await softKeyboard()
    await show(0)
    expect(hook.current).toEqual({ height: 0, visible: true })
  })

  it('hands a sheet each event with its duration, and removes both listeners', async () => {
    const calls: string[] = []
    const unsubscribe = subscribeSoftKeyboard(
      (height, duration) => calls.push(`show ${height} ${duration}`),
      (duration) => calls.push(`hide ${duration}`)
    )
    await show(336, 250)
    await hide(180)
    expect(calls).toEqual(['show 336 250', 'hide 180'])
    unsubscribe()
    expect(keyboard.removed.sort()).toEqual(['keyboardWillHide', 'keyboardWillShow'])
  })

  it('reads a keyboard already up from metrics(), and 0 when there is none', () => {
    expect(currentSoftKeyboardHeight()).toBe(0)
    keyboard.metrics = { height: 291 }
    expect(currentSoftKeyboardHeight()).toBe(291)
  })

  it('never seeds the hook from metrics(), so a stale iOS reading cannot open it', async () => {
    // RN clears metrics() on didHide, after the willHide this hook closes on.
    keyboard.metrics = { height: 291 }
    const hook = await softKeyboard()
    expect(hook.current).toEqual({ height: 0, visible: false })
  })
})
