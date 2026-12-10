import { afterEach, expect, it, vi } from 'vitest'
import { builtInAppThemePalette } from '../../../src/shared/app-theme-palette'
import { applyMobileColorScheme, colors, paletteForScheme } from './mobile-theme'
import { themedStyles } from './themed-styles'

vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T): T => styles } }))

afterEach(() => {
  applyMobileColorScheme('dark')
})

it('serves each scheme its own stylesheet, including ones built before the switch', () => {
  const styles = themedStyles(() => ({ row: { backgroundColor: colors.bgBase } }))
  const merged = themedStyles(() => ({ ...styles }))
  expect(merged.row.backgroundColor).toBe(paletteForScheme('dark').bgBase)

  applyMobileColorScheme('light')
  expect(styles.row.backgroundColor).toBe(paletteForScheme('light').bgBase)
  expect(merged.row.backgroundColor).toBe(paletteForScheme('light').bgBase)

  applyMobileColorScheme('dark')
  expect(merged.row.backgroundColor).toBe(paletteForScheme('dark').bgBase)
})

it('refreshes styles for another palette in the same scheme and when it returns to Graphite', () => {
  const styles = themedStyles(() => ({ row: { backgroundColor: colors.bgBase } }))
  const id = 'github-dark-dimmed'
  const palette = builtInAppThemePalette(id, 'dark')
  if (!palette) {
    throw new Error('Missing bundled GitHub Dark Dimmed palette')
  }
  applyMobileColorScheme('dark', { id, palette })
  expect(styles.row.backgroundColor).toBe('#22272e')
  applyMobileColorScheme('dark')
  expect(styles.row.backgroundColor).toBe(paletteForScheme('dark').bgBase)
})
