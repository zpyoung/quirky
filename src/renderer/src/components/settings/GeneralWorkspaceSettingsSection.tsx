import type React from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { OpenInMenuSetting } from './OpenInMenuSetting'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSwitchRow } from './SettingsFormControls'
import { SettingsGroup } from './SettingsGroup'
import { AgentSettingChangeDot } from './AgentSettingChangeDot'
import { WorkspaceDirectorySetting } from './WorkspaceDirectorySetting'
import { translate } from '@/i18n/i18n'
import { GlobalWorktreeVisibilitySourcesSetting } from './GlobalWorktreeVisibilitySourcesSetting'
import { GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID } from '@/lib/settings-navigation-types'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import type { GeneralSubPage } from './general-sub-pages'
import { HostOwnedSettingsNotice } from './HostOwnedSettingsNotice'
import { useSettingsHostScope } from './settings-host-scope-context'
import { useHostOwnedSettings } from './use-host-owned-settings'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'

type GeneralWorkspaceSubPage = Exclude<GeneralSubPage, 'editor'>

type GeneralWorkspaceSettingsSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  page?: GeneralWorkspaceSubPage
}

export function GeneralWorkspaceSettingsSection({
  settings,
  updateSettings,
  page
}: GeneralWorkspaceSettingsSectionProps): React.JSX.Element {
  const showFolder = !page || page === 'folder'
  const showWorktrees = !page || page === 'worktrees'
  const showOpenIn = !page || page === 'open-in'
  const { scope, hostName } = useSettingsHostScope()
  const host = useHostOwnedSettings({
    target: scope.target,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    hostName
  })
  const hostValues = host.settings.state === 'ready' ? host.settings.values : null
  return (
    <div className="flex flex-col gap-6">
      {showFolder ? (
        <SettingsGroup
          title={translate('settings.general.pages.folder', 'Workspace folder')}
          description={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.e2955d9ccb',
            'Configure where new workspaces are created.'
          )}
        >
          <div id={GENERAL_SETTING_ANCHORS.folder} data-settings-row="" className="scroll-mt-6">
            <WorkspaceDirectorySetting settings={settings} updateSettings={updateSettings} />
          </div>
          <SearchableSetting
            id={GENERAL_SETTING_ANCHORS.nesting}
            title={translate(
              'auto.components.settings.GeneralWorkspaceSettingsSection.ba3480642f',
              'Nest Workspaces'
            )}
            description={translate(
              'auto.components.settings.GeneralWorkspaceSettingsSection.4fbf910ded',
              'Create workspaces inside a repo-named subfolder.'
            )}
            keywords={['nested', 'subfolder', 'directory']}
          >
            {hostValues !== null ? (
              <SettingsSwitchRow
                settingKey={scope.target.kind === 'local' ? 'nestWorkspaces' : undefined}
                label={translate(
                  'auto.components.settings.GeneralWorkspaceSettingsSection.ba3480642f',
                  'Nest Workspaces'
                )}
                description={translate(
                  'auto.components.settings.GeneralWorkspaceSettingsSection.4fbf910ded',
                  'Create workspaces inside a repo-named subfolder.'
                )}
                checked={hostValues.nestWorkspaces}
                onChange={() => void host.update({ nestWorkspaces: !hostValues.nestWorkspaces })}
              />
            ) : (
              <HostOwnedSettingsNotice state={host.settings.state} hostName={hostName} />
            )}
          </SearchableSetting>
        </SettingsGroup>
      ) : null}

      {showWorktrees ? (
        <SettingsGroup
          title={
            <span className="inline-flex items-center gap-2">
              {translate('settings.general.pages.worktrees', 'Worktrees from other tools')}
              {scope.target.kind === 'local' && (
                <AgentSettingChangeDot setting="worktreeVisibilityDefaults" />
              )}
            </span>
          }
          description={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.externalWorktreesDescription',
            'Choose which worktrees created outside Quirky appear by default on this host.'
          )}
        >
          <div
            id={GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID}
            data-settings-section={GLOBAL_WORKTREE_VISIBILITY_SETTINGS_TARGET_ID}
            className="scroll-mt-6"
          >
            <SearchableSetting
              title={translate(
                'auto.components.settings.GeneralWorkspaceSettingsSection.externalWorktrees',
                'External worktrees'
              )}
              description={translate(
                'auto.components.settings.GeneralWorkspaceSettingsSection.externalWorktreesDescription',
                'Choose which worktrees created outside Quirky appear by default on this host.'
              )}
              keywords={[
                'external',
                'non-Quirky',
                'worktree',
                'visibility',
                'sidebar',
                'show',
                'hide',
                'source',
                'location',
                'root',
                'Claude',
                'GSD'
              ]}
            >
              <GlobalWorktreeVisibilitySourcesSetting
                key={getRuntimeTargetHostId(scope.target)}
                hostScope={scope}
              />
            </SearchableSetting>
          </div>
        </SettingsGroup>
      ) : null}

      {showOpenIn ? (
        <SettingsGroup
          title={translate('settings.general.pages.openIn', 'Open in')}
          description={translate(
            'auto.components.settings.GeneralWorkspaceSettingsSection.3d538a98f7',
            "Choose apps available from a workspace's Open in menu."
          )}
        >
          <div
            id={GENERAL_SETTING_ANCHORS.openIn}
            data-settings-section={GENERAL_SETTING_ANCHORS.openIn}
            className="scroll-mt-6"
          >
            <SearchableSetting
              title={translate(
                'auto.components.settings.GeneralWorkspaceSettingsSection.008f92085f',
                'Open In Apps'
              )}
              description={translate(
                'auto.components.settings.GeneralWorkspaceSettingsSection.3d538a98f7',
                "Choose apps available from a workspace's Open in menu."
              )}
              keywords={[
                'open in',
                'open menu',
                'editor',
                'launcher',
                'cursor',
                'zed',
                'windsurf',
                'devin',
                'devin desktop',
                'command',
                'vscode',
                'finder',
                'file explorer'
              ]}
              className="space-y-3"
            >
              <OpenInMenuSetting
                applications={settings.openInApplications}
                updateSettings={updateSettings}
              />
            </SearchableSetting>
          </div>
        </SettingsGroup>
      ) : null}
    </div>
  )
}
