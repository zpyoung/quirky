import { describe, expect, it } from 'vitest'
import { resolveBottomDrawerFillHeight } from './bottom-drawer-fill-height'
import { resolveBottomDrawerKeyboardInset } from './bottom-drawer-keyboard-inset'
import { resolveBottomDrawerMounted } from './bottom-drawer-mount-state'

describe('resolveBottomDrawerFillHeight', () => {
  it.each([
    ['fills the space under the safe top when the keyboard is closed', 844, 54, 0, 774],
    [
      'shrinks by the keyboard inset so the sheet top stays under the status bar',
      844,
      54,
      292,
      482
    ],
    ['never expands past the space above the keyboard on tiny viewports', 400, 50, 300, 34]
  ])('%s', (_name, screenHeight, topInset, keyboardInset, height) => {
    expect(
      resolveBottomDrawerFillHeight({ screenHeight, topInset, keyboardInset, topGap: 16 })
    ).toBe(height)
  })
})

describe('resolveBottomDrawerKeyboardInset', () => {
  it.each([
    ['uses the full keyboard frame for iOS fill sheets', 'ios', true, 336, 34, 336],
    ['uses the full keyboard frame for Android fill sheets', 'android', true, 300, 48, 300],
    ['subtracts the home indicator for iOS content-sized sheets', 'ios', false, 336, 34, 302],
    // Android keyboard height does not include the nav bar (session terminal lift).
    ['uses the full IME height for Android content-sized sheets', 'android', false, 300, 48, 300],
    ['never returns a negative inset', 'ios', false, 20, 34, 0]
  ] as const)('%s', (_name, platform, fillAvailable, keyboardHeight, bottomInset, inset) => {
    expect(
      resolveBottomDrawerKeyboardInset({ keyboardHeight, bottomInset, fillAvailable, platform })
    ).toBe(inset)
  })
})

describe('resolveBottomDrawerMounted', () => {
  it.each([
    [true, false, true],
    [true, true, true],
    [false, true, true],
    [false, false, false]
  ])('visible %s, mounted %s: mounted %s', (visible, mounted, expected) => {
    expect(resolveBottomDrawerMounted(visible, mounted)).toBe(expected)
  })
})
