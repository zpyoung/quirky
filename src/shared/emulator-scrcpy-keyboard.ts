export const EMULATOR_KEYBOARD_PASTE_MAX_BYTES = 4 * 1024

// Android KeyEvent codes for screen keyboard navigation, not arbitrary device actions.
export const ANDROID_NAVIGATION_KEY_CODES = {
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Tab: 61,
  Enter: 66,
  Backspace: 67,
  PageUp: 92,
  PageDown: 93,
  Delete: 112,
  Home: 122,
  End: 123
} as const

export type AndroidNavigationKey = keyof typeof ANDROID_NAVIGATION_KEY_CODES

export type ScrcpyKeyboardInput = (
  | { kind: 'key'; key: AndroidNavigationKey; shift: boolean }
  | { kind: 'text'; text: string; paste?: boolean }
) & { hardware?: { usage: number; shift: boolean } }
