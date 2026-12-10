import { BrowserWindow, nativeTheme } from 'electron'
import {
  resolveAppColorMode,
  resolveAppThemePalette,
  type AppThemeSettings
} from '../../shared/resolve-app-theme'

export const WINDOW_BACKGROUND = { dark: '#0c0d0f', light: '#eef0f3' } as const

/** Native window fill matching the rail, so no window flashes the wrong mode before first paint. */
export function resolveWindowBackground(
  settings: AppThemeSettings | undefined,
  systemPrefersDark: boolean
): string {
  return (
    resolveAppThemePalette(settings, systemPrefersDark)?.rail ??
    WINDOW_BACKGROUND[resolveAppColorMode(settings?.theme, systemPrefersDark)]
  )
}

/** Repaints every open window's native fill; never shows, focuses or reorders one. */
export function repaintAllWindowBackgrounds(settings: AppThemeSettings): void {
  const color = resolveWindowBackground(settings, nativeTheme.shouldUseDarkColors)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.setBackgroundColor(color)
    }
  }
}
