import { useSyncExternalStore } from 'react'
import {
  getMobileColorScheme,
  getMobilePaletteKey,
  subscribeMobileColorScheme,
  type MobileColorScheme
} from './mobile-theme'

export function useMobilePaletteKey(): string {
  return useSyncExternalStore(subscribeMobileColorScheme, getMobilePaletteKey)
}

// Subscribe to palette changes even if the native light/dark mode did not change.
export function useMobileColorScheme(): MobileColorScheme {
  useMobilePaletteKey()
  return getMobileColorScheme()
}
