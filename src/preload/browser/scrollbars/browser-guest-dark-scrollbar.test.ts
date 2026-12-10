import { describe, expect, it } from 'vitest'
import {
  BROWSER_GUEST_NATIVE_THEME_UPDATED,
  BROWSER_TAB_SCROLLBARS_ARGUMENT
} from '../../../shared/browser-guest-native-theme'
import {
  PRELOAD_BROWSER_GUEST_NATIVE_THEME_UPDATED,
  PRELOAD_BROWSER_TAB_SCROLLBARS_ARGUMENT
} from './browser-guest-dark-scrollbar'

describe('browser guest dark scrollbar preload', () => {
  it('uses the channel and argument the main process sends', () => {
    expect(PRELOAD_BROWSER_GUEST_NATIVE_THEME_UPDATED).toBe(BROWSER_GUEST_NATIVE_THEME_UPDATED)
    expect(PRELOAD_BROWSER_TAB_SCROLLBARS_ARGUMENT).toBe(BROWSER_TAB_SCROLLBARS_ARGUMENT)
  })
})
