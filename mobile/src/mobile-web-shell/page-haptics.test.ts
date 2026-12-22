// Asserted against `expo-haptics`, so the app's own platform split is exercised too.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_HAPTICS_KINDS } from './bridge/bridge-haptics-notify'

/** Annotated rather than asserted: the platform is a two-value union and the log starts empty. */
type MockDevice = { platform: { OS: 'ios' | 'android' }; calls: string[] }

const device = vi.hoisted((): MockDevice => ({ platform: { OS: 'ios' }, calls: [] }))
const { calls, platform } = device

vi.mock('react-native', () => ({ Platform: device.platform }))

vi.mock('expo-haptics', () => ({
  impactAsync: (style: string) => {
    device.calls.push(`impact:${style}`)
    return Promise.resolve()
  },
  selectionAsync: () => {
    device.calls.push('selection')
    return Promise.resolve()
  },
  notificationAsync: (type: string) => {
    device.calls.push(`notification:${type}`)
    return Promise.resolve()
  },
  performAndroidHapticsAsync: (constant: string) => {
    device.calls.push(`android:${constant}`)
    return Promise.resolve()
  },
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Error: 'error' },
  AndroidHaptics: {
    Long_Press: 'long-press',
    Gesture_Start: 'gesture-start',
    Confirm: 'confirm',
    Reject: 'reject',
    Clock_Tick: 'clock-tick'
  }
}))

import { playPageHaptic } from './page-haptics'

beforeEach(() => {
  calls.length = 0
  platform.OS = 'ios'
})

describe('the haptic a page asked for, on iOS', () => {
  it.each([
    ['mediumImpact', 'impact:medium'],
    ['selection', 'selection'],
    ['success', 'notification:success'],
    ['error', 'notification:error'],
    ['edgeBump', 'impact:light']
  ] as const)('plays %s as %s', (kind, expected) => {
    playPageHaptic(kind)
    expect(calls).toEqual([expected])
  })
})

describe('the same haptic on Android', () => {
  it.each([
    ['mediumImpact', 'android:long-press'],
    ['selection', 'android:gesture-start'],
    ['success', 'android:confirm'],
    ['error', 'android:reject'],
    ['edgeBump', 'android:clock-tick']
  ] as const)('plays %s as %s', (kind, expected) => {
    platform.OS = 'android'
    playPageHaptic(kind)
    expect(calls).toEqual([expected])
  })
})

describe('the kinds and the functions behind them', () => {
  it('spends exactly one call per notify, which is what a per-row tap can afford', () => {
    for (const kind of BRIDGE_HAPTICS_KINDS) {
      playPageHaptic(kind)
    }
    expect(calls).toHaveLength(BRIDGE_HAPTICS_KINDS.length)
  })

  it('plays a different device call for every kind, so no two share a row', () => {
    for (const kind of BRIDGE_HAPTICS_KINDS) {
      playPageHaptic(kind)
    }
    expect(new Set(calls).size).toBe(BRIDGE_HAPTICS_KINDS.length)
  })
})
