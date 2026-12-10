import { SettingsGroup } from './SettingsGroup'
import { ActiveSettingsSectionProvider, SettingsSection } from './SettingsSection'
import { SettingsContentScrollElementProvider } from './settings-content-scroll-element'
import { SettingsHeader } from './SettingsHeader'
import { getGeneralSubPageTitle } from './general-sub-pages'
import { SettingsSidebar } from './SettingsSidebar'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import type { SettingsRenderContext } from './settings-render-context'
import {
  renderAccountsSettingsSection,
  renderAgentsSettingsSection,
  renderDesktopCapabilitySettingsSections,
  renderLinearSettingsSection,
  renderMcpServersSettingsSection,
  renderOrchestrationSettingsSection,
  renderPeersSettingsSection
} from './settings-capability-section-renderers'
import {
  renderSessionHistorySettingsSection,
  renderAutomationsSettingsSection,
  renderGeneralSettingsSection,
  renderWorkspaceCleanupSettingsSection,
  renderIntegrationsSettingsSection,
  renderMobileSettingsSection,
  renderSetupGuideSettingsSection
} from './settings-setup-workflow-section-renderers'
import {
  renderGitSettingsSection,
  renderTasksSettingsSection
} from './settings-git-task-section-renderers'
import {
  renderBrowserSettingsSection,
  renderFloatingWorkspaceSettingsSection,
  renderMobileEmulatorSettingsSection,
  renderQuickCommandsSettingsSection,
  renderTerminalSettingsSection
} from './settings-interface-primary-section-renderers'
import {
  renderAppearanceSettingsSection,
  renderChatSettingsSection,
  renderInputSettingsSection,
  renderNotificationsSettingsSection,
  renderShortcutsSettingsSection,
  renderStatsSettingsSection
} from './settings-interface-secondary-section-renderers'
import {
  renderDeveloperPermissionsSettingsSection,
  renderServersSettingsSection,
  renderSshSettingsSection
} from './settings-remote-security-section-renderers'
import {
  renderAdvancedSettingsSection,
  renderDevSettingsSection,
  renderExperimentalSettingsSection,
  renderPluginsSettingsSection
} from './settings-advanced-section-renderers'
import { renderProjectSettingsSections } from './settings-project-section-renderer'
import { ForkSessionHandoffSettingsSection } from './fork-session-handoff/ForkSessionHandoffSettingsSection'
import { PipelinesSettingsSection } from './pipelines/PipelinesSettingsSection'
import { AvatarSettingsSection } from './AvatarSettingsSection'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from './SettingsHostScopePicker'
import { SettingsHostScopeProvider } from './settings-host-scope-context'
import { getSettingsHostServerName } from './settings-render-context'

export function renderSettingsLoading(
  interactions: SettingsInteractionController
): React.JSX.Element {
  return (
    <div
      ref={interactions.setSettingsRootNode}
      className="settings-view-shell flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      <div className="flex flex-1 items-center justify-center text-muted-foreground">
        {translate('auto.components.settings.Settings.c7ad095d96', 'Loading settings...')}
      </div>
    </div>
  )
}

export function renderSettingsPage(context: SettingsRenderContext): React.JSX.Element {
  const { model, interactions, navigation, actions, view } = context
  const activeSectionTitle =
    navigation.navSectionById.get(model.activeSectionId)?.title ??
    translate('auto.components.settings.Settings.7807c11c4d', 'General')
  const generalSubPageTitle =
    model.activeSectionId === 'general' && model.generalSubPage
      ? getGeneralSubPageTitle(model.generalSubPage)
      : undefined
  const hostPicker =
    !model.isWebClient &&
    shouldShowSettingsHostScopePicker(model.settingsHostScope, model.runtimeEnvironments) ? (
      <SettingsHostScopePicker
        scope={model.settingsHostScope}
        environments={model.runtimeEnvironments}
        onChoose={model.setSettingsHostChoice}
      />
    ) : null

  return (
    <SettingsHostScopeProvider
      value={{ scope: model.settingsHostScope, hostName: getSettingsHostServerName(model) }}
    >
      <div
        ref={interactions.setSettingsRootNode}
        className="settings-view-shell flex min-h-0 flex-1 overflow-hidden bg-background"
      >
        <SettingsSidebar
          settings={model.settings}
          activeSectionId={model.activeSectionId}
          generalGroups={view.generalNavGroups}
          repoSections={view.repoNavSections}
          hasRepos={model.repos.length > 0}
          searchCandidates={navigation.searchCandidates}
          searchInputRef={interactions.searchInputRef}
          searchAutoFocus={model.settingsNavigationTarget == null}
          onBack={interactions.closeSettingsPageWithPromptGuard}
          onSelectSection={actions.scrollToSection}
          onOpenSearchResult={(result) => void actions.openSettingsSearchResult(result)}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SettingsHeader
            title={activeSectionTitle}
            subPageTitle={generalSubPageTitle}
            hostPicker={hostPicker}
            onGeneral={() => void actions.scrollToSection('general')}
            onClose={() => void interactions.closeSettingsPageWithPromptGuard()}
          />
          <div
            ref={interactions.setContentScrollNode}
            className={cn(
              'min-h-0 flex-1',
              view.isFocusedShortcutsPane ? 'overflow-hidden' : 'overflow-y-auto scrollbar-sleek'
            )}
          >
            <div
              className={cn(
                'mx-auto flex w-full flex-col gap-10 px-8 pt-10',
                view.isFocusedShortcutsPane ? 'h-full pb-6' : 'pb-24',
                view.isFocusedSetupGuidePane || model.activeSectionId === 'pipelines'
                  ? 'max-w-6xl'
                  : 'max-w-4xl'
              )}
            >
              {navigation.visibleNavSections.length === 0 ? (
                <div className="flex min-h-[24rem] items-center justify-center rounded-2xl border border-dashed border-border/60 bg-card/30 text-sm text-muted-foreground">
                  {translate(
                    'auto.components.settings.Settings.3c88ec55d6',
                    'No settings found for "'
                  )}
                  {model.settingsSearchQuery.trim()}
                  {translate('auto.components.settings.Settings.add3b97ee6', '"')}
                </div>
              ) : (
                <SettingsContentScrollElementProvider value={interactions.contentScrollElement}>
                  <ActiveSettingsSectionProvider value={model.activeSectionId}>
                    {renderAgentsSettingsSection(context)}
                    {renderAccountsSettingsSection(context)}
                    {renderOrchestrationSettingsSection(context)}
                    {renderLinearSettingsSection(context)}
                    {model.isWebClient ? null : <AvatarSettingsSection />}
                    {renderPeersSettingsSection(context)}
                    {renderMcpServersSettingsSection(context)}
                    {renderDesktopCapabilitySettingsSections(context)}
                    {renderSetupGuideSettingsSection(context)}
                    {renderGeneralSettingsSection(context)}
                    {renderWorkspaceCleanupSettingsSection(context)}
                    {renderIntegrationsSettingsSection(context)}
                    {renderMobileSettingsSection(context)}
                    {renderAutomationsSettingsSection(context)}
                    <SettingsSection
                      id="pipelines"
                      title={translate('settings.pipelines.title', 'Pipelines')}
                      description={translate(
                        'settings.pipelines.description',
                        'The process a workstream follows: its stages, who runs each one, and what has to be true to move on. Each workstream keeps its own copy from the day it starts, so edits here apply to new workstreams.'
                      )}
                      searchEntries={navigation.getSectionSearchEntries('pipelines')}
                    >
                      {view.isSectionMounted('pipelines') ? (
                        <SettingsGroup bodyClassName="py-4">
                          <PipelinesSettingsSection />
                        </SettingsGroup>
                      ) : null}
                    </SettingsSection>
                    {renderSessionHistorySettingsSection(context)}
                    {renderGitSettingsSection(context)}
                    {renderTasksSettingsSection(context)}
                    {renderTerminalSettingsSection(context)}
                    {renderQuickCommandsSettingsSection(context)}
                    <ForkSessionHandoffSettingsSection />
                    {renderBrowserSettingsSection(context)}
                    {renderMobileEmulatorSettingsSection(context)}
                    {renderFloatingWorkspaceSettingsSection(context)}
                    {renderAppearanceSettingsSection(context)}
                    {renderChatSettingsSection(context)}
                    {renderInputSettingsSection(context)}
                    {renderNotificationsSettingsSection(context)}
                    {renderShortcutsSettingsSection(context)}
                    {renderStatsSettingsSection(context)}
                    {renderServersSettingsSection(context)}
                    {renderSshSettingsSection(context)}
                    {renderDeveloperPermissionsSettingsSection(context)}
                    {renderAdvancedSettingsSection(context)}
                    {renderDevSettingsSection(context)}
                    {renderExperimentalSettingsSection(context)}
                    {renderPluginsSettingsSection(context)}
                    {renderProjectSettingsSections(context)}
                  </ActiveSettingsSectionProvider>
                </SettingsContentScrollElementProvider>
              )}
            </div>
          </div>
        </div>
      </div>
    </SettingsHostScopeProvider>
  )
}
