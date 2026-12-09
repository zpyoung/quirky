import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  MAX_BROWSER_MEMORY_SAVER_HOURS,
  MIN_BROWSER_MEMORY_SAVER_HOURS,
  getEffectiveBrowserMemorySaverHours
} from '../../../../shared/browser-memory-saver'
import { translate } from '@/i18n/i18n'
import { getBrowserMemorySaverSearchEntry } from './browser-memory-saver-search'
import { SearchableSetting } from './SearchableSetting'
import { NumberField, SettingsSwitchRow } from './SettingsFormControls'

type BrowserMemorySaverSettingProps = {
  settings: Pick<GlobalSettings, 'browserGuestWorktreeRetentionBudget' | 'browserMemorySaverHours'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserMemorySaverSetting({
  settings,
  updateSettings
}: BrowserMemorySaverSettingProps): React.JSX.Element {
  const entry = getBrowserMemorySaverSearchEntry()
  // The switch keeps its original kill-switch key so existing opt-outs carry over.
  const enabled = settings.browserGuestWorktreeRetentionBudget !== false

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      id="browser-memory-saver"
    >
      <div className="space-y-2">
        <SettingsSwitchRow
          label={entry.title}
          description={entry.description}
          checked={enabled}
          onChange={() => updateSettings({ browserGuestWorktreeRetentionBudget: !enabled })}
        />
        {enabled ? (
          <NumberField
            label={translate('settings.browser.memorySaver.unviewedForLabel', 'Unviewed for')}
            description={translate(
              'settings.browser.memorySaver.unviewedForDescription',
              "How long a tab goes unviewed before it's freed."
            )}
            value={getEffectiveBrowserMemorySaverHours(settings.browserMemorySaverHours)}
            min={MIN_BROWSER_MEMORY_SAVER_HOURS}
            max={MAX_BROWSER_MEMORY_SAVER_HOURS}
            step={1}
            integer
            suffix={translate('settings.browser.memorySaver.hoursSuffix', 'hours')}
            onChange={(hours) => updateSettings({ browserMemorySaverHours: hours })}
          />
        ) : null}
      </div>
    </SearchableSetting>
  )
}
