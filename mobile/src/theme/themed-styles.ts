import { StyleSheet, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native'
import { colors } from './mobile-theme'

type NamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle | ImageStyle }

export type ThemedStyles<T> = { readonly styles: T }

/** A module-scope StyleSheet built from the app palette. */
export function themedStyleSheet<T extends NamedStyles<T>>(
  create: (palette: typeof colors) => T
): ThemedStyles<T> {
  return { styles: StyleSheet.create(create(colors)) }
}

export function useThemedStyles<T>(sheet: ThemedStyles<T>): T {
  return sheet.styles
}
