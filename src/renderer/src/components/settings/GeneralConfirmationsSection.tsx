import type React from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { translate } from '@/i18n/i18n'
import { SettingsGroup } from './SettingsGroup'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSwitchRow } from './SettingsFormControls'

export function GeneralConfirmationsSection({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  return (
    <SettingsGroup title={translate('settings.general.confirmations.title', 'Confirmations')}>
      <SearchableSetting
        title={translate(
          'auto.components.settings.GeneralPane.5cb5475664',
          'Confirm before closing pinned tabs'
        )}
        description={translate(
          'auto.components.settings.GeneralPane.36b2a5dc6d',
          'Show a confirmation dialog before a pinned tab is closed.'
        )}
        keywords={['pinned', 'tab', 'confirm', 'close']}
      >
        <SettingsSwitchRow
          label={translate(
            'auto.components.settings.GeneralPane.5cb5475664',
            'Confirm before closing pinned tabs'
          )}
          description={translate(
            'auto.components.settings.GeneralPane.36b2a5dc6d',
            'Show a confirmation dialog before a pinned tab is closed.'
          )}
          checked={settings.confirmClosePinnedTab ?? true}
          onChange={() =>
            updateSettings({ confirmClosePinnedTab: !(settings.confirmClosePinnedTab ?? true) })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={translate(
          'auto.components.settings.GeneralPane.confirm_running_terminal_close',
          'Confirm before closing running terminals'
        )}
        description={translate(
          'auto.components.settings.GeneralPane.confirm_running_terminal_close_description',
          'Ask before stopping a running agent or command when closing a terminal.'
        )}
        keywords={['terminal', 'agent', 'command', 'confirm', 'close', 'OMP']}
      >
        <SettingsSwitchRow
          label={translate(
            'auto.components.settings.GeneralPane.confirm_running_terminal_close',
            'Confirm before closing running terminals'
          )}
          description={translate(
            'auto.components.settings.GeneralPane.confirm_running_terminal_close_description',
            'Ask before stopping a running agent or command when closing a terminal.'
          )}
          checked={!settings.skipCloseTerminalWithRunningProcessConfirm}
          onChange={() =>
            updateSettings({
              skipCloseTerminalWithRunningProcessConfirm:
                !settings.skipCloseTerminalWithRunningProcessConfirm
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        id="general-skip-delete-worktree-confirm"
        title={translate(
          'auto.components.settings.GeneralWorkspaceSettingsSection.9f380934cf',
          'Ask Before Deleting Workspaces'
        )}
        description={translate(
          'auto.components.settings.GeneralWorkspaceSettingsSection.5734db82af',
          'Show a confirmation dialog before deleting a workspace.'
        )}
        keywords={['delete', 'worktree', 'confirm', 'dialog', 'skip', 'prompt']}
      >
        <SettingsSwitchRow
          label={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.9f380934cf',
            'Ask Before Deleting Workspaces'
          )}
          description={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.28bc3d085e',
            'Show a confirmation before deleting a workspace from the context menu. Failed deletes still surface a Force Delete fallback.'
          )}
          checked={!settings.skipDeleteWorktreeConfirm}
          onChange={() =>
            updateSettings({
              skipDeleteWorktreeConfirm: !settings.skipDeleteWorktreeConfirm
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        id="general-skip-delete-automation-confirm"
        title={translate(
          'auto.components.settings.GeneralWorkspaceSettingsSection.ea98373cd8',
          'Ask Before Deleting Automations'
        )}
        description={translate(
          'auto.components.settings.GeneralWorkspaceSettingsSection.d2dd2ca2e3',
          'Show a confirmation dialog before deleting an automation and its run history.'
        )}
        keywords={['delete', 'automation', 'confirm', 'dialog', 'skip', 'prompt']}
      >
        <SettingsSwitchRow
          label={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.ea98373cd8',
            'Ask Before Deleting Automations'
          )}
          description={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.824b98a0d9',
            'Show a confirmation before deleting automations and their run history.'
          )}
          checked={!settings.skipDeleteAutomationConfirm}
          onChange={() =>
            updateSettings({
              skipDeleteAutomationConfirm: !settings.skipDeleteAutomationConfirm
            })
          }
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
