import { translate } from '@/i18n/i18n'
import { SettingsRow, SettingsSubsectionHeader, SettingsSwitchRow } from '../SettingsFormControls'
import { SearchableSetting } from '../SearchableSetting'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** What cleanup never removes, and whether ignored files also keep a workspace. */
export function WorkspaceCleanupProtectionSection({
  keepIgnoredFiles,
  disabled,
  onToggleKeepIgnoredFiles
}: {
  keepIgnoredFiles: boolean
  disabled: boolean
  onToggleKeepIgnoredFiles: () => void
}): React.JSX.Element {
  const search = getWorkspaceCleanupSettingsSearchParts()
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={translate('components.settings.workspaceCleanup.protection.title', 'Protection')}
      />
      <div className="divide-y divide-border/50">
        <SettingsRow
          label={translate(
            'components.settings.workspaceCleanup.protection.alwaysKeptLabel',
            'Always kept'
          )}
          description={translate(
            'components.settings.workspaceCleanup.protection.alwaysKeptList',
            'Pinned workspaces, running agents or terminals, open workstreams, avatar holds, open pull requests, unsaved editor changes, uncommitted changes, unpushed commits.'
          )}
          control={null}
        />
        <SearchableSetting {...search.keepIgnoredFiles}>
          <SettingsSwitchRow
            label={search.keepIgnoredFiles.title}
            description={search.keepIgnoredFiles.description}
            checked={keepIgnoredFiles}
            disabled={disabled}
            onChange={onToggleKeepIgnoredFiles}
          />
        </SearchableSetting>
      </div>
    </section>
  )
}
