import type React from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { translate } from '@/i18n/i18n'
import { SettingsGroup } from './SettingsGroup'
import {
  ConfirmClosePinnedTabRow,
  SkipCloseTerminalWithRunningProcessConfirmRow,
  SkipDeleteWorktreeConfirmRow,
  SkipDeleteAutomationConfirmRow
} from './general-setting-rows'

export function GeneralConfirmationsSection({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  return (
    <SettingsGroup title={translate('settings.general.confirmations.title', 'Confirmations')}>
      <ConfirmClosePinnedTabRow settings={settings} updateSettings={updateSettings} />

      <SkipCloseTerminalWithRunningProcessConfirmRow
        settings={settings}
        updateSettings={updateSettings}
      />

      <SkipDeleteWorktreeConfirmRow settings={settings} updateSettings={updateSettings} />

      <SkipDeleteAutomationConfirmRow settings={settings} updateSettings={updateSettings} />
    </SettingsGroup>
  )
}
