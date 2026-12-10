import { resolveAppColorMode, resolveAppThemePalette } from '../../../shared/resolve-app-theme'
import { useAppStore } from '@/store'
import { useSystemPrefersDark } from '@/components/terminal-pane/use-system-prefers-dark'

/** Resolved app theme that re-renders when a `system` theme flips with the OS. */
export function useDocumentDarkTheme(): boolean {
  const systemDark = useSystemPrefersDark()
  return useAppStore(
    ({ settings }) =>
      (resolveAppThemePalette(settings, systemDark)?.mode ??
        resolveAppColorMode(settings?.theme, systemDark)) === 'dark'
  )
}
