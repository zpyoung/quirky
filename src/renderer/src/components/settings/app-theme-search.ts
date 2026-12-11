import { BUILT_IN_APP_THEMES } from '../../../../shared/built-in-app-themes'
import {
  GRAPHITE_APP_THEME,
  MATCH_TERMINAL_APP_THEME,
  type AppColorMode
} from '../../../../shared/app-theme-settings'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchableSelectOption } from './SettingsSearchableSelect'
import type { SettingsSearchEntry } from './settings-search'

export type AppThemeSearchEntry = SettingsSearchEntry & {
  mode: AppColorMode
  search: string
  options: SettingsSearchableSelectOption[]
}

export const getAppThemeEntries = createLocalizedCatalog((): AppThemeSearchEntry[] => {
  const graphite = translate('settings.appearance.appTheme.graphite', 'Graphite')
  const match = translate(
    'auto.components.settings.AppearancePane.leftSidebarAppearance.matchTerminal',
    'Match Terminal'
  )
  const search = translate('settings.appearance.appTheme.search', 'Search themes…')
  const description = translate(
    'settings.appearance.appTheme.description',
    'Choose app colors for this mode. Match Terminal follows the terminal palette across the window.'
  )
  return (['light', 'dark'] as const).map((mode) => {
    const options = BUILT_IN_APP_THEMES.filter((choice) => choice.mode === mode)
    return {
      mode,
      title:
        mode === 'light'
          ? translate('settings.appearance.appTheme.light', 'Light theme')
          : translate('settings.appearance.appTheme.dark', 'Dark theme'),
      description,
      keywords: [
        graphite,
        match,
        translate('auto.components.settings.app.theme.search.8ffc7f1711', 'VS Code'),
        translate('auto.components.settings.app.theme.search.ca4987fce9', 'GitHub'),
        ...options.map(({ label }) => label)
      ],
      search,
      options: [
        { value: GRAPHITE_APP_THEME, label: graphite },
        {
          value: MATCH_TERMINAL_APP_THEME,
          label: match,
          keywords: [translate('auto.components.settings.app.theme.search.d35cff513f', 'terminal')]
        },
        ...options.map(({ id, label }) => ({ value: id, label }))
      ]
    }
  })
})

export const getAppThemeBackgroundEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'app-theme-background',
  title: translate('settings.appThemeBackground.label', 'Background image'),
  description: translate(
    'settings.appThemeBackground.description',
    'Choose an image for terminals and chats. Lower Background Opacity to show it.'
  ),
  keywords: [
    translate('auto.components.settings.app.theme.search.7ac7383507', 'background'),
    translate('auto.components.settings.app.theme.search.1e1344e8ec', 'wallpaper'),
    translate('auto.components.settings.app.theme.search.f19e630be9', 'image'),
    translate('auto.components.settings.app.theme.search.e93ae38f3b', 'opacity')
  ]
}))
