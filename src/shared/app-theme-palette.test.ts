import { describe, expect, it } from 'vitest'
import {
  appThemeIdForMode,
  appThemeSettingsUpdate,
  normalizeAppThemeSettings
} from './app-theme-settings'
import { builtInAppThemePalette, type AppThemePalette } from './app-theme-palette'
import { resolveAppThemePalette } from './resolve-app-theme'
import { BUILT_IN_APP_THEMES } from './built-in-app-themes'
import { getDefaultSettings } from './constants'
import { contrastRatio, parseCssRgbColor } from './terminal-title-contrast'

function expectContrast(foreground: string, background: string, minimum = 4.5): void {
  const text = parseCssRgbColor(foreground)
  const surface = parseCssRgbColor(background)
  if (!text || !surface) {
    throw new Error(`Expected opaque sRGB colors: ${foreground} on ${background}`)
  }
  expect(contrastRatio(text, surface), `${foreground} on ${background}`).toBeGreaterThanOrEqual(
    minimum
  )
}

function expectReadablePalette(palette: AppThemePalette | null): void {
  if (!palette) {
    throw new Error('Expected a theme palette')
  }
  for (const surface of [
    palette.background,
    palette.rail,
    palette.card,
    palette.popover,
    palette.raised,
    palette.hover
  ]) {
    expectContrast(palette.foreground, surface)
    expectContrast(palette.mutedForeground, surface)
    expectContrast(palette.link, surface)
    expectContrast(palette.ring, surface, 3)
  }
  expectContrast(palette.primaryForeground, palette.primary)
}

describe('app theme palettes', () => {
  it.each(BUILT_IN_APP_THEMES)('keeps $label readable', ({ id, mode }) => {
    expectReadablePalette(builtInAppThemePalette(id, mode))
  })

  it.each(['#747474', '#767777', '#f3fafb', '#06222b'])(
    'keeps Match Terminal legible on %s',
    (background) => {
      const settings = {
        ...getDefaultSettings('/tmp'),
        theme: 'dark' as const,
        appThemeDark: 'match-terminal',
        terminalColorOverrides: { foreground: background, background, blue: background }
      }
      const palette = resolveAppThemePalette(settings, true)
      expect(palette?.background).toBe(background)
      expectReadablePalette(palette)
    }
  )

  it('follows the chosen terminal palette without changing the requested system slot', () => {
    const settings = {
      ...getDefaultSettings('/tmp'),
      theme: 'system' as const,
      appThemeDark: 'match-terminal',
      appThemeLight: 'github-light-default',
      terminalColorOverrides: { foreground: '#141414', background: '#f1efe8' }
    }
    expect(resolveAppThemePalette(settings, true)).toMatchObject({
      mode: 'light',
      background: '#f1efe8'
    })
    expect(resolveAppThemePalette(settings, false)).toMatchObject({
      mode: 'light',
      background: '#ffffff'
    })
  })

  it.each([
    'Canvas',
    'light-dark(#fff, #000)',
    '#fff; background: red',
    'var(--foreground)',
    'rgb(1 2 3) red'
  ])('refuses to paint %s from saved terminal settings', (background) => {
    const settings = {
      ...getDefaultSettings('/tmp'),
      theme: 'dark' as const,
      appThemeDark: 'match-terminal',
      terminalColorOverrides: { background }
    }
    expect(resolveAppThemePalette(settings, true)).toBeNull()
    expect(appThemeIdForMode(settings, 'dark')).toBe('match-terminal')
  })
})

describe('app theme settings across versions', () => {
  it('migrates the legacy sidebar to empty slots without displacing a saved choice', () => {
    expect(
      normalizeAppThemeSettings({
        leftSidebarAppearanceMode: 'match-terminal',
        appThemeLight: 'github-light-default'
      })
    ).toEqual({
      appThemeLight: 'github-light-default',
      appThemeDark: 'match-terminal'
    })
  })

  it('explicitly resets one slot without re-migrating it or clearing the other slot', () => {
    const legacy = { leftSidebarAppearanceMode: 'match-terminal' } as const
    const settings = { ...legacy, ...appThemeSettingsUpdate(legacy, { appThemeLight: 'graphite' }) }
    expect(normalizeAppThemeSettings(settings)).toEqual({
      appThemeLight: 'graphite',
      appThemeDark: 'match-terminal'
    })
    expect(settings.leftSidebarAppearanceMode).toBe('match-terminal')
    expect(
      appThemeSettingsUpdate(settings, { appThemeDark: 'graphite' }).leftSidebarAppearanceMode
    ).toBe('default')
  })

  it('retains a newer client’s selection while falling back until it can be painted', () => {
    const settings = { ...getDefaultSettings('/tmp'), appThemeDark: 'future-palette' }
    expect(resolveAppThemePalette(settings, true)).toBeNull()
    expect(normalizeAppThemeSettings(settings).appThemeDark).toBe('future-palette')
    expect(appThemeSettingsUpdate(settings, { appThemeDark: 'invalid://color' }).appThemeDark).toBe(
      'future-palette'
    )
  })
})
