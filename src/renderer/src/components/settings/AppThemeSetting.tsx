import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { appThemeIdForMode } from '../../../../shared/app-theme-settings'
import { translate } from '@/i18n/i18n'
import type { AppThemeSearchEntry } from './app-theme-search'
import { SearchableSetting } from './SearchableSetting'
import { SettingsRow } from './SettingsFormControls'
import { SettingsSearchableSelect } from './SettingsSearchableSelect'

export function AppThemeSetting({
  entry,
  settings,
  updateSettings,
  forceVisible
}: {
  entry: AppThemeSearchEntry
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const value = appThemeIdForMode(settings, entry.mode)
  const options = entry.options.some((option) => option.value === value)
    ? entry.options
    : [
        ...entry.options,
        {
          value,
          label: translate(
            'settings.appearance.appTheme.unavailable',
            'Unavailable theme (using Graphite)'
          ),
          disabled: true
        }
      ]
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={entry.title}
        description={entry.description}
        control={
          <SettingsSearchableSelect
            ariaLabel={entry.title}
            value={value}
            groups={[{ key: 'app-themes', options }]}
            searchPlaceholder={entry.search}
            onValueChange={(id) =>
              updateSettings(entry.mode === 'dark' ? { appThemeDark: id } : { appThemeLight: id })
            }
          />
        }
      />
    </SearchableSetting>
  )
}
