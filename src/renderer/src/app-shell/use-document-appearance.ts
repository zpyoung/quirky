import { useEffect } from 'react'
import { resolveAppThemePalette } from '../../../shared/resolve-app-theme'
import { buildAppFontFamily } from '@/lib/app-font-family'
import {
  subscribeToSystemPrefersDarkChange,
  useSystemPrefersDark
} from '@/components/terminal-pane/use-system-prefers-dark'
import { paintAppTheme } from '../lib/app-theme-paint'
import { scheduleRuntimeGraphSync } from '../runtime/sync-runtime-graph'
import { useAppStore } from '../store'
import { useAppThemeBackground } from './use-app-theme-background'

export function useDocumentAppearance(syncMobile = true): void {
  useAppThemeBackground()
  const systemDark = useSystemPrefersDark()
  const theme = useAppStore((state) => state.settings?.theme)
  const palette = useAppStore((state) => resolveAppThemePalette(state.settings, systemDark))
  const appFontFamily = useAppStore((state) => state.settings?.appFontFamily)

  useEffect(() => {
    if (theme) {
      paintAppTheme(theme, palette, syncMobile)
    }
  }, [theme, palette, systemDark, syncMobile])

  useEffect(() => {
    if (syncMobile && theme === 'system') {
      // A system change does not mutate settings, but paired terminal colors may have changed.
      return subscribeToSystemPrefersDarkChange(scheduleRuntimeGraphSync)
    }
  }, [theme, syncMobile])

  useEffect(() => {
    document.documentElement.style.setProperty(
      '--app-font-family',
      buildAppFontFamily(appFontFamily)
    )
  }, [appFontFamily])
}
