import { StyleSheet } from 'react-native'
import { getMobilePaletteKey } from './mobile-theme'

// Module-scope styles that read `colors`: built once per palette.
export function themedStyles<T extends Record<string, unknown>>(create: () => T): T {
  const built = new Map<string, T>()
  const current = (): T => {
    const key = getMobilePaletteKey()
    let styles = built.get(key)
    if (styles === undefined) {
      styles = create()
      built.set(key, styles)
    }
    return styles
  }
  const live = { ...current() }
  for (const key of Object.keys(live)) {
    Object.defineProperty(live, key, { enumerable: true, get: () => current()[key] })
  }
  return live
}

// Drop-in for a module-scope `StyleSheet.create` that reads `colors`.
export function themedStyleSheet<T extends StyleSheet.NamedStyles<T>>(create: () => T): T {
  return themedStyles(() => StyleSheet.create(create()))
}
