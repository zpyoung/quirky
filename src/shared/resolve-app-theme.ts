import {
  appThemeIdForMode,
  MATCH_TERMINAL_APP_THEME,
  type AppColorMode,
  type AppThemeSlots
} from './app-theme-settings'
import {
  builtInAppThemePalette,
  terminalAppThemePalette,
  type AppThemePalette
} from './app-theme-palette'
import type { GlobalSettings } from './global-settings-types'
import {
  lookupTerminalTheme,
  resolveConfiguredTerminalColors,
  selectTerminalTheme,
  type TerminalThemeSelectionSettings
} from './terminal-theme-selection'

export type AppThemeSettings = TerminalThemeSelectionSettings &
  AppThemeSlots &
  Pick<
    GlobalSettings,
    'terminalColorOverrides' | 'terminalCustomThemes' | 'leftSidebarAppearanceMode'
  >

const matchCache = new WeakMap<
  AppThemeSettings,
  Partial<Record<AppColorMode, AppThemePalette | null>>
>()
const lastTerminal = new Map<
  AppColorMode,
  {
    background: string | undefined
    foreground: string | undefined
    blue: string | undefined
    palette: AppThemePalette | null
  }
>()

export function resolveAppThemePalette(
  settings: AppThemeSettings | null | undefined,
  systemDark: boolean
): AppThemePalette | null {
  if (!settings) {
    return null
  }
  const mode = resolveAppColorMode(settings.theme, systemDark)
  const id = appThemeIdForMode(settings, mode)
  if (id !== MATCH_TERMINAL_APP_THEME) {
    return builtInAppThemePalette(id, mode)
  }
  const cached = matchCache.get(settings)
  if (cached && mode in cached) {
    return cached[mode] ?? null
  }
  const { background, foreground } = resolveConfiguredTerminalColors(settings, systemDark)
  const selectedTheme = lookupTerminalTheme(
    settings,
    selectTerminalTheme(settings, systemDark).themeName
  )
  const blue = settings.terminalColorOverrides?.blue ?? selectedTheme?.blue
  const previous = lastTerminal.get(mode)
  if (
    previous &&
    previous.background === background &&
    previous.foreground === foreground &&
    previous.blue === blue
  ) {
    matchCache.set(settings, { ...cached, [mode]: previous.palette })
    return previous.palette
  }
  const palette = terminalAppThemePalette(background, foreground, blue)
  lastTerminal.set(mode, { background, foreground, blue, palette })
  matchCache.set(settings, { ...cached, [mode]: palette })
  return palette
}

export function resolveAppColorMode(
  theme: GlobalSettings['theme'] | undefined,
  systemDark: boolean
): AppColorMode {
  return theme === 'dark' || theme === 'light' ? theme : systemDark ? 'dark' : 'light'
}
