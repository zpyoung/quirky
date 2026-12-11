import { RemoteStatsPane, StatsPane } from '../stats/StatsPane'
import { AppearancePane } from './AppearancePane'
import { ChatSettingsSection } from './ChatSettingsSection'
import { InputPane } from './InputPane'
import { NotificationsPane } from './NotificationsPane'
import { HostNotificationsPane } from './HostNotificationsPane'
import { ShortcutsPane } from './ShortcutsPane'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSection } from './SettingsSection'
import { SettingsHostScopeUnavailableNotice } from './SettingsHostScopePicker'
import { translate } from '@/i18n/i18n'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'

export function renderAppearanceSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, interactions, navigation, view } = context
  return (
    <SettingsSection
      id="appearance"
      title={translate('auto.components.settings.Settings.2b4474780a', 'Appearance')}
      description={translate(
        'auto.components.settings.Settings.6d1a27e193',
        'Theme, zoom, app and terminal appearance, sidebars, and status bar.'
      )}
      searchEntries={navigation.getSectionSearchEntries('appearance')}
    >
      {view.isSectionMounted('appearance') ? (
        <AppearancePane
          settings={model.settings}
          updateSettings={model.updateSettings}
          applyTheme={navigation.applyTheme}
          fontSuggestions={model.fontSuggestions}
          terminalFontSuggestions={model.terminalFontSuggestions}
          onRequestFontSuggestions={interactions.requestFontSuggestions}
          systemPrefersDark={model.systemPrefersDark}
          ghostty={model.ghostty}
          warpThemes={model.warpThemes}
        />
      ) : null}
    </SettingsSection>
  )
}

export type ChatSettingsRenderContext = {
  model: Pick<
    SettingsRenderContext['model'],
    | 'settings'
    | 'settingsHostScope'
    | 'updateSettings'
    | 'setHasUnsavedChatPromptChanges'
    | 'sourceControlAiPromptDiscardSignal'
    | 'hasUnsavedChatPromptChanges'
    | 'showDesktopOnlySettings'
  >
  interactions: Pick<SettingsRenderContext['interactions'], 'writeSourceControlAiSettingsOrThrow'>
  navigation: Pick<SettingsRenderContext['navigation'], 'getSectionSearchEntries'>
  view: Pick<SettingsRenderContext['view'], 'isSectionMounted'>
}

export function renderChatSettingsSection(context: ChatSettingsRenderContext): React.JSX.Element {
  const { model, interactions, navigation, view } = context
  return (
    <ChatSettingsSection
      settings={model.settings}
      hostScope={model.settingsHostScope}
      updateSettings={model.updateSettings}
      writeSourceControlAiSettings={interactions.writeSourceControlAiSettingsOrThrow}
      onChatPromptDirtyChange={model.setHasUnsavedChatPromptChanges}
      chatPromptDiscardSignal={model.sourceControlAiPromptDiscardSignal}
      hasUnsavedChatPromptChanges={model.hasUnsavedChatPromptChanges}
      searchEntries={navigation.getSectionSearchEntries('chat')}
      showDesktopOnlySettings={model.showDesktopOnlySettings}
      isMounted={view.isSectionMounted('chat')}
    />
  )
}

export function renderInputSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation } = context
  return (
    <SettingsSection
      id="input"
      title={translate('auto.components.settings.Settings.d7a3e635b6', 'Input & Editing')}
      description={translate(
        'auto.components.settings.Settings.d0b7021d64',
        'Selection and editing behavior.'
      )}
      searchEntries={navigation.getSectionSearchEntries('input')}
    >
      <SettingsGroup bodyClassName="py-4">
        <InputPane settings={model.settings} updateSettings={model.updateSettings} />
      </SettingsGroup>
    </SettingsSection>
  )
}

export function renderNotificationsSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const { available, target } = model.settingsHostScope
  const hostName = getSettingsHostServerName(model)
  return model.showDesktopOnlySettings ? (
    <SettingsSection
      id="notifications"
      title={translate('auto.components.settings.Settings.9907545fa3', 'Notifications')}
      description={
        hostName
          ? translate(
              'components.settings.notifications.server.description',
              'Alerts {{host}} sends for its agents and terminals.',
              { host: hostName }
            )
          : translate(
              'auto.components.settings.Settings.7210ac09c4',
              'Native desktop notifications for agent activity and terminal events.'
            )
      }
      searchEntries={navigation.getSectionSearchEntries('notifications')}
    >
      {!view.isSectionMounted('notifications') ? null : !available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <SettingsGroup bodyClassName="py-4">
          {target.kind === 'environment' ? (
            <HostNotificationsPane
              key={target.environmentId}
              environmentId={target.environmentId}
              hostName={
                hostName ||
                translate('components.settings.notifications.server.fallbackHost', 'this server')
              }
            />
          ) : (
            <NotificationsPane settings={model.settings} updateSettings={model.updateSettings} />
          )}
        </SettingsGroup>
      )}
    </SettingsSection>
  ) : null
}

export function renderShortcutsSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { navigation, view } = context
  return (
    <SettingsSection
      id="shortcuts"
      title={translate('auto.components.settings.Settings.23bf7a1ad4', 'Shortcuts')}
      description={translate(
        'auto.components.settings.Settings.a737a4bb22',
        'Keyboard shortcuts for common actions.'
      )}
      searchEntries={navigation.getSectionSearchEntries('shortcuts')}
      className={
        view.isFocusedShortcutsPane ? 'flex min-h-0 flex-1 flex-col space-y-0 gap-6' : undefined
      }
      bodyClassName={view.isFocusedShortcutsPane ? 'min-h-0 flex-1 overflow-hidden' : undefined}
    >
      {view.isSectionMounted('shortcuts') ? (
        <SettingsGroup
          className="flex min-h-0 flex-1 flex-col"
          bodyClassName="flex min-h-0 flex-1 flex-col py-4"
        >
          <ShortcutsPane />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}

export function renderStatsSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, view } = context
  const { available, target } = model.settingsHostScope
  return (
    <SettingsSection
      id="stats"
      title={translate('auto.components.settings.Settings.954a8f5aef', 'Stats & Usage')}
      description={translate(
        'auto.components.settings.Settings.8acf3f22e0',
        'Quirky stats plus Claude, Codex, OpenCode, Muse token analytics and Grok subscription usage.'
      )}
      searchEntries={navigation.getSectionSearchEntries('stats')}
    >
      {!view.isSectionMounted('stats') ? null : !available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <SettingsGroup bodyClassName="py-4">
          {target.kind === 'environment' ? (
            <RemoteStatsPane
              key={target.environmentId}
              environmentId={target.environmentId}
              hostName={
                model.runtimeEnvironments.find(({ id }) => id === target.environmentId)?.name
              }
            />
          ) : (
            <StatsPane />
          )}
        </SettingsGroup>
      )}
    </SettingsSection>
  )
}
