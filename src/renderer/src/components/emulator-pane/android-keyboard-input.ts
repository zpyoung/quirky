import { matchingUsKeyboardUsage } from '../../../../shared/emulator-keyboard-frame'
import {
  ANDROID_NAVIGATION_KEY_CODES,
  type AndroidNavigationKey,
  type ScrcpyKeyboardInput
} from '../../../../shared/emulator-scrcpy-keyboard'
import type { SimulatorKeyPress } from './simulator-keyboard-input'

function isNavigationKey(key: string): key is AndroidNavigationKey {
  return Object.hasOwn(ANDROID_NAVIGATION_KEY_CODES, key)
}

export function androidKeyboardInput({
  code,
  key,
  shift,
  capsLetter
}: SimulatorKeyPress): ScrcpyKeyboardInput | null {
  const hardwareShift = shift || capsLetter
  const usage = matchingUsKeyboardUsage(code, key, hardwareShift)
  const hardware = usage === null ? undefined : { usage, shift: hardwareShift }
  if (isNavigationKey(key)) {
    return { kind: 'key', key, shift, hardware }
  }
  if (key.length === 1 || (key.length === 2 && (key.codePointAt(0) ?? 0) > 0xffff)) {
    return { kind: 'text', text: key, hardware }
  }
  return null
}
