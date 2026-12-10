import type { GlobalSettings } from './global-settings-types'

export const GRAPHITE_APP_THEME = 'graphite'
export const MATCH_TERMINAL_APP_THEME = 'match-terminal'

export type AppColorMode = 'light' | 'dark'
export type AppThemeSlots = { appThemeLight?: string; appThemeDark?: string }
type LegacyThemeSettings = AppThemeSlots & Pick<GlobalSettings, 'leftSidebarAppearanceMode'>

// Keep IDs from newer clients even when this build cannot paint them.
function themeId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value) ? value : undefined
}

export function appThemeIdForMode(
  settings: Partial<LegacyThemeSettings> | null | undefined,
  mode: AppColorMode
): string {
  const slot = themeId(mode === 'dark' ? settings?.appThemeDark : settings?.appThemeLight)
  return (
    slot ??
    (settings?.leftSidebarAppearanceMode === 'match-terminal' &&
    settings.appThemeDark !== MATCH_TERMINAL_APP_THEME &&
    settings.appThemeLight !== MATCH_TERMINAL_APP_THEME
      ? MATCH_TERMINAL_APP_THEME
      : GRAPHITE_APP_THEME)
  )
}

export function normalizeAppThemeSettings(
  settings: Partial<LegacyThemeSettings> | null | undefined
): AppThemeSlots {
  return {
    appThemeLight: appThemeIdForMode(settings, 'light'),
    appThemeDark: appThemeIdForMode(settings, 'dark')
  }
}

/** A modern choice is explicit per slot; old clients still see the legacy sidebar mirror. */
export function appThemeSettingsUpdate(
  current: LegacyThemeSettings,
  updates: Partial<LegacyThemeSettings>
): Partial<LegacyThemeSettings> {
  if (
    !('appThemeLight' in updates) &&
    !('appThemeDark' in updates) &&
    !('leftSidebarAppearanceMode' in updates)
  ) {
    return {}
  }
  const modern = 'appThemeLight' in updates || 'appThemeDark' in updates
  let appThemeLight = themeId(updates.appThemeLight) ?? appThemeIdForMode(current, 'light')
  let appThemeDark = themeId(updates.appThemeDark) ?? appThemeIdForMode(current, 'dark')
  if (!modern && updates.leftSidebarAppearanceMode === 'match-terminal') {
    if (appThemeLight === GRAPHITE_APP_THEME) {
      appThemeLight = MATCH_TERMINAL_APP_THEME
    }
    if (appThemeDark === GRAPHITE_APP_THEME) {
      appThemeDark = MATCH_TERMINAL_APP_THEME
    }
  } else if (!modern && updates.leftSidebarAppearanceMode === 'default') {
    // Distinguish clearing our compatibility mirror from removing a custom tint.
    if (current.leftSidebarAppearanceMode === 'match-terminal') {
      if (appThemeLight === MATCH_TERMINAL_APP_THEME) {
        appThemeLight = GRAPHITE_APP_THEME
      }
      if (appThemeDark === MATCH_TERMINAL_APP_THEME) {
        appThemeDark = GRAPHITE_APP_THEME
      }
    }
  }
  const sidebar = updates.leftSidebarAppearanceMode ?? current.leftSidebarAppearanceMode
  return {
    appThemeLight,
    appThemeDark,
    leftSidebarAppearanceMode:
      sidebar === 'tinted'
        ? sidebar
        : appThemeLight === MATCH_TERMINAL_APP_THEME || appThemeDark === MATCH_TERMINAL_APP_THEME
          ? 'match-terminal'
          : 'default'
  }
}
