import { colors } from './mobile-theme'

/** Quirky Mobile is dark-only, so every screen reads the one palette. */
export function useMobileColors(): typeof colors {
  return colors
}
