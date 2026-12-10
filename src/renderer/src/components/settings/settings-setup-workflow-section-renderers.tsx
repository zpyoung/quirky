import { SessionHistorySettingsPane } from './SessionHistorySettingsPane'
import { AutomationsSettingsPane } from './AutomationsSettingsPane'
import { GeneralPane } from './GeneralPane'
import { WorkspaceCleanupSettingsPane } from './workspace-cleanup/WorkspaceCleanupSettingsPane'
import { IntegrationsPane } from './IntegrationsPane'
import { MobileSettingsPane } from './MobileSettingsPane'
import { SettingsSetupGuidePane } from './SettingsSetupGuidePane'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSection } from './SettingsSection'
import { translate } from '@/i18n/i18n'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'
import type { SettingsRenderContext } from './settings-render-context'

export function renderSetupGuideSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { navigation, view } = context
  return (
    <SettingsSection
      id="setup-guide"
      title={translate('auto.components.settings.Settings.6d119427ef', 'Onboarding checklist')}
      description={translate(
        'auto.components.settings.Settings.6855b0f77d',
        'Finish the core workflows that make Quirky useful for parallel agent work.'
      )}
      searchEntries={navigation.getSectionSearchEntries('setup-guide')}
      bodyClassName="overflow-hidden"
    >
      {view.isSectionMounted('setup-guide') ? <SettingsSetupGuidePane /> : null}
    </SettingsSection>
  )
}

export function renderGeneralSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, interactions, navigation, terminal, view } = context
  return (
    <SettingsSection
      id="general"
      hideHeader={model.generalSubPage != null}
      title={translate('auto.components.settings.Settings.7807c11c4d', 'General')}
      description={translate(
        'auto.components.settings.Settings.f9b77539fd',
        'Workspace defaults, app setup, and maintenance.'
      )}
      searchEntries={navigation.getSectionSearchEntries('general')}
    >
      {view.isSectionMounted('general') ? (
        <GeneralPane
          settings={model.settings}
          updateSettings={model.updateSettings}
          fontSuggestions={model.terminalFontSuggestions}
          onRequestFontSuggestions={interactions.requestFontSuggestions}
          wslSupportedPlatform={terminal.localWslSupportedPlatform}
          wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
          wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
          wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
          subPage={model.generalSubPage}
          onSelectSubPage={(page) => {
            model.setGeneralSubPage(page)
            interactions.contentScrollRef.current?.scrollTo({ top: 0 })
          }}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderWorkspaceCleanupSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="workspace-cleanup"
      title={translate('components.settings.workspaceCleanup.title', 'Workspace Cleanup')}
      description={translate(
        'components.settings.workspaceCleanup.description',
        "Remove workspaces you're done with. Before removing anything, Quirky checks again for unsaved work."
      )}
      searchEntries={navigation.getSectionSearchEntries('workspace-cleanup')}
    >
      {view.isSectionMounted('workspace-cleanup') ? (
        <WorkspaceCleanupSettingsPane
          key={getRuntimeTargetHostId(model.settingsHostScope.target)}
          hostScope={model.settingsHostScope}
          settings={model.settings}
          updateSettings={model.updateSettingsOrThrow}
        />
      ) : null}
    </SettingsSection>
  ) : null
}

export function renderIntegrationsSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element {
  const { navigation, view } = context
  return (
    <SettingsSection
      id="integrations"
      title={translate('auto.components.settings.Settings.c9ca101a3b', 'Integrations')}
      description={translate(
        'auto.components.settings.Settings.b07041697f',
        'Connect GitHub, GitLab, Linear, and source-hosting services.'
      )}
      searchEntries={navigation.getSectionSearchEntries('integrations')}
    >
      {view.isSectionMounted('integrations') ? <IntegrationsPane /> : null}
    </SettingsSection>
  )
}

export function renderMobileSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="mobile"
      title={translate('auto.components.settings.Settings.c40dadaac8', 'Mobile')}
      badge="Beta"
      description={translate(
        'auto.components.settings.Settings.c6c01ac209',
        'Control terminals and agents from your phone.'
      )}
      searchEntries={navigation.getSectionSearchEntries('mobile')}
    >
      {view.isSectionMounted('mobile') ? (
        <SettingsGroup bodyClassName="py-4">
          <MobileSettingsPane />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  ) : null
}

export function renderAutomationsSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="automations"
      title={translate('auto.components.settings.automations.title', 'Automations')}
      description={translate(
        'auto.components.settings.automations.description',
        'Schedule agent work and choose whether Automations appears in the sidebar.'
      )}
      searchEntries={navigation.getSectionSearchEntries('automations')}
    >
      {view.isSectionMounted('automations') ? (
        <SettingsGroup bodyClassName="py-4">
          <AutomationsSettingsPane
            settings={model.settings}
            updateSettings={model.updateSettings}
          />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}

export function renderSessionHistorySettingsSection(
  context: SettingsRenderContext
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="session-history"
      title={translate('sessionHistory.settings.title', 'Agent Session Search')}
      description={translate(
        'sessionHistory.settings.description',
        'Search everything your agents have said and done, on this computer and on any paired Quirky server.'
      )}
      searchEntries={navigation.getSectionSearchEntries('session-history')}
    >
      {view.isSectionMounted('session-history') ? (
        <SettingsGroup bodyClassName="py-4">
          <SessionHistorySettingsPane
            settings={model.settings}
            updateSettings={model.updateSettingsOrThrow}
          />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}
