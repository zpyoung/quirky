import type React from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { useAppStore } from '../../store'
import { CliSection } from './CliSection'
import { GeneralConfirmationsSection } from './GeneralConfirmationsSection'
import { GeneralEditorSettingsSection } from './GeneralEditorSettingsSection'
import { GeneralUpdateSettingsSection } from './GeneralUpdateSettingsSection'
import { GeneralWorkspaceSettingsSection } from './GeneralWorkspaceSettingsSection'
import {
  getGeneralCliSearchEntries,
  getGeneralImportSearchEntries,
  getGeneralNavigationSearchEntries,
  getGeneralPaneSearchEntries,
  getGeneralUpdateSearchEntries
} from './general-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralSubPageTitle, type GeneralSubPage } from './general-sub-pages'
import { ImportFromOrcaSettingsSection } from '../import-from-orca/ImportFromOrcaSettingsSection'
import { RecentTabOrderControl } from './RecentTabOrderControl'
import { matchesSettingsSearch } from './settings-search'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSwitchRow } from './SettingsFormControls'
import { SettingsGroup } from './SettingsGroup'
import { SettingsNavigationRow } from './SettingsNavigationRow'
import { translate } from '@/i18n/i18n'
import { defaultScopeHost } from '@/lib/default-creation-host'

export {
  createAutoSaveDelayDraftState,
  updateAutoSaveDelayDraftState,
  type AutoSaveDelayDraftState
} from './auto-save-delay-draft'
export { shouldCommitOpenInApplicationsDraft } from './OpenInMenuSetting'

type GeneralSearchEntry = ReturnType<typeof getGeneralNavigationSearchEntries>[number]

export function getDesktopPlatformFromUserAgent(userAgent: string): 'darwin' | 'win32' | 'other' {
  if (userAgent.includes('Mac')) {
    return 'darwin'
  }
  if (userAgent.includes('Windows')) {
    return 'win32'
  }
  return 'other'
}

export { getGeneralPaneSearchEntries }

export function getTabOrderControlSearchKeywords(
  navigationEntries: GeneralSearchEntry[] = getGeneralNavigationSearchEntries()
): string[] {
  const tabOrderSearchEntry = navigationEntries[0]
  return tabOrderSearchEntry
    ? [
        tabOrderSearchEntry.title,
        tabOrderSearchEntry.description ?? '',
        ...(tabOrderSearchEntry.keywords ?? [])
      ]
    : []
}

type GeneralPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  updateSettingsOrThrow?: (updates: Partial<GlobalSettings>) => void | Promise<void>
  fontSuggestions: string[]
  onRequestFontSuggestions?: () => void
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
  subPage?: GeneralSubPage | null
  onSelectSubPage?: (page: GeneralSubPage) => void
}

export function GeneralPane({
  settings,
  updateSettings,
  updateSettingsOrThrow,
  fontSuggestions,
  onRequestFontSuggestions,
  wslSupportedPlatform,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading,
  subPage = null,
  onSelectSubPage
}: GeneralPaneProps): React.JSX.Element {
  const searchQuery = useAppStore((s) => s.settingsSearchQuery)
  const sourceDefaultsSupportedRuntimeEnvironmentId = useAppStore(
    (s) => s.worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId
  )
  const defaultsSupportedRuntimeEnvironmentId = useAppStore(
    (s) => s.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId
  )
  const activeRuntimeTarget = defaultScopeHost(settings)
  const defaultsSupported =
    activeRuntimeTarget.kind === 'local' ||
    activeRuntimeTarget.environmentId === defaultsSupportedRuntimeEnvironmentId
  const sourceDefaultsSupported =
    defaultsSupported &&
    (activeRuntimeTarget.kind === 'local' ||
      activeRuntimeTarget.environmentId === sourceDefaultsSupportedRuntimeEnvironmentId)

  if (subPage === 'editor') {
    return (
      <GeneralEditorSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        fontSuggestions={fontSuggestions}
        onRequestFontSuggestions={onRequestFontSuggestions}
      />
    )
  }

  if (subPage) {
    return (
      <GeneralWorkspaceSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        updateSettingsOrThrow={updateSettingsOrThrow}
        defaultsSupported={defaultsSupported}
        sourceDefaultsSupported={sourceDefaultsSupported}
        page={subPage}
      />
    )
  }

  const generalNavigationSearchEntries = getGeneralNavigationSearchEntries()
  const tabOrderKeywords = getTabOrderControlSearchKeywords(generalNavigationSearchEntries)
  const openInSummary =
    settings.openInApplications?.map((application) => application.label).join(', ') ||
    translate('settings.general.openIn.none', 'No apps added')

  return (
    <div className="flex flex-col gap-6">
      {matchesSettingsSearch(searchQuery, generalNavigationSearchEntries) ? (
        <SettingsGroup
          title={translate('auto.components.settings.GeneralPane.d58fccfd84', 'Navigation')}
        >
          <RecentTabOrderControl
            ctrlTabOrderMode={settings.ctrlTabOrderMode ?? 'mru'}
            keywords={tabOrderKeywords}
            updateSettings={updateSettings}
          />
          <SearchableSetting
            title={translate(
              'auto.components.settings.GeneralPane.editor_preview_tabs',
              'Reuse a preview tab when browsing files'
            )}
            description={translate(
              'auto.components.settings.GeneralPane.editor_preview_tabs_description',
              'Single-clicking a file in the Explorer, or following a link in Markdown source, reuses one italic preview tab per group instead of opening a new one. Editing, double-clicking, or pinning keeps that tab open. Turn this off to give every file its own tab.'
            )}
            keywords={['preview', 'tab', 'editor', 'explorer', 'reuse', 'replace', 'italic']}
          >
            <SettingsSwitchRow
              label={translate(
                'auto.components.settings.GeneralPane.editor_preview_tabs',
                'Reuse a preview tab when browsing files'
              )}
              description={translate(
                'auto.components.settings.GeneralPane.editor_preview_tabs_description',
                'Single-clicking a file in the Explorer, or following a link in Markdown source, reuses one italic preview tab per group instead of opening a new one. Editing, double-clicking, or pinning keeps that tab open. Turn this off to give every file its own tab.'
              )}
              checked={settings.editorPreviewTabsEnabled ?? true}
              onChange={() =>
                updateSettings({
                  editorPreviewTabsEnabled: !(settings.editorPreviewTabsEnabled ?? true)
                })
              }
            />
          </SearchableSetting>
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={translate('settings.general.workspaces.title', 'Workspaces')}>
        <SettingsNavigationRow
          title={getGeneralSubPageTitle('folder')}
          description={settings.workspaceDir}
          value={
            settings.nestWorkspaces
              ? translate('settings.general.folder.perProject', 'Folder per project')
              : translate('settings.general.folder.oneFolder', 'One folder')
          }
          onClick={() => onSelectSubPage?.('folder')}
        />
        <SettingsNavigationRow
          title={getGeneralSubPageTitle('worktrees')}
          description={translate(
            'settings.general.worktrees.description',
            'Claude Code, GSD and other locations'
          )}
          onClick={() => onSelectSubPage?.('worktrees')}
        />
        <SettingsNavigationRow
          title={getGeneralSubPageTitle('open-in')}
          description={translate(
            'settings.general.openIn.description',
            'Apps in a workspace’s Open in menu'
          )}
          value={openInSummary}
          onClick={() => onSelectSubPage?.('open-in')}
        />
      </SettingsGroup>

      <GeneralConfirmationsSection settings={settings} updateSettings={updateSettings} />

      <SettingsGroup
        title={translate(
          'auto.components.settings.GeneralEditorSettingsSection.45c6e85c4d',
          'Editor'
        )}
      >
        <SearchableSetting
          id={GENERAL_SETTING_ANCHORS.autoSave}
          title={translate(
            'auto.components.settings.GeneralEditorSettingsSection.0df2e4fd12',
            'Auto Save Files'
          )}
          description={translate(
            'auto.components.settings.GeneralEditorSettingsSection.70bb30feb1',
            'Save editor and editable diff changes automatically after a short pause.'
          )}
          keywords={['autosave', 'save']}
        >
          <SettingsSwitchRow
            label={translate(
              'auto.components.settings.GeneralEditorSettingsSection.0df2e4fd12',
              'Auto Save Files'
            )}
            description={translate(
              'auto.components.settings.GeneralEditorSettingsSection.70bb30feb1',
              'Save editor and editable diff changes automatically after a short pause.'
            )}
            checked={settings.editorAutoSave}
            onChange={() => updateSettings({ editorAutoSave: !settings.editorAutoSave })}
          />
        </SearchableSetting>
        <SettingsNavigationRow
          title={getGeneralSubPageTitle('editor')}
          description={translate(
            'settings.general.editor.description',
            'Saving, editor, diff and Markdown options'
          )}
          value={
            settings.diffDefaultView === 'side-by-side'
              ? translate('settings.general.editor.sideBySide', 'Side-by-side diffs')
              : translate('settings.general.editor.inline', 'Inline diffs')
          }
          onClick={() => onSelectSubPage?.('editor')}
        />
      </SettingsGroup>

      {matchesSettingsSearch(searchQuery, getGeneralCliSearchEntries()) ? (
        <SettingsGroup bodyClassName="py-4">
          <CliSection
            currentPlatform={getDesktopPlatformFromUserAgent(navigator.userAgent)}
            settings={settings}
            wslSupportedPlatform={wslSupportedPlatform}
            wslAvailable={wslAvailable}
            wslCapabilitiesLoading={wslCapabilitiesLoading}
          />
        </SettingsGroup>
      ) : null}

      {matchesSettingsSearch(searchQuery, getGeneralImportSearchEntries()) ? (
        <SettingsGroup bodyClassName="py-4">
          <ImportFromOrcaSettingsSection />
        </SettingsGroup>
      ) : null}

      {matchesSettingsSearch(searchQuery, getGeneralUpdateSearchEntries()) ? (
        <SettingsGroup bodyClassName="py-4">
          <GeneralUpdateSettingsSection />
        </SettingsGroup>
      ) : null}
    </div>
  )
}
