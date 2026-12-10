import { AccountsPane } from './AccountsPane'
import { AgentsPane } from './AgentsPane'
import { ComputerUsePane } from './ComputerUsePane'
import { LinearAgentSkillPane } from './LinearAgentSkillPane'
import { OrchestrationPane } from './OrchestrationPane'
import { PeersPane } from './PeersPane'
import { SettingsGroup } from './SettingsGroup'
import { McpServersPane } from './mcp-servers/McpServersPane'
import { VoicePane } from './voice/VoicePane'
import { SettingsSection } from './SettingsSection'
import { SettingsHostScopeUnavailableNotice } from './SettingsHostScopePicker'
import { LOCAL_SETTINGS_HOST_SCOPE } from './settings-host-scope'
import { wslHostDistroForTarget } from '@/lib/wsl-host-account-owner'
import { translate } from '@/i18n/i18n'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'

export function renderAgentsSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, terminal, view } = context
  return (
    <SettingsSection
      id="agents"
      title={translate('auto.components.settings.Settings.8afa676615', 'Agents')}
      description={translate(
        'auto.components.settings.Settings.ec1ba547f7',
        'Manage AI agents, set a default, and customize commands.'
      )}
      searchEntries={navigation.getSectionSearchEntries('agents')}
    >
      {view.isSectionMounted('agents') ? (
        <SettingsGroup bodyClassName="py-4">
          <AgentsPane
            settings={model.settings}
            updateSettings={model.updateSettings}
            hostScope={model.settingsHostScope}
            wslSupportedPlatform={terminal.localWslSupportedPlatform}
            wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
            wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
            wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
          />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}

export function renderAccountsSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, terminal, view } = context
  const wslHostDistro = wslHostDistroForTarget(
    model.settingsHostScope.target,
    model.runtimeEnvironments
  )
  return (
    <SettingsSection
      id="accounts"
      title={translate('auto.components.settings.Settings.ad6c529693', 'AI Provider Accounts')}
      description={translate(
        'auto.components.settings.Settings.21f09426ea',
        'Optional. Quirky works with your existing provider logins; add accounts only if you want Quirky to help switch between them.'
      )}
      badge={translate('auto.hooks.useSettingsNavigationMetadata.7c79d3b7bf', 'Optional')}
      searchEntries={navigation.getSectionSearchEntries('accounts')}
    >
      {!view.isSectionMounted('accounts') ? null : (
        <SettingsGroup bodyClassName="py-4">
          {!model.settingsHostScope.available ? (
            <SettingsHostScopeUnavailableNotice />
          ) : wslHostDistro ? (
            <AccountsPane
              settings={model.settings}
              updateSettings={model.updateSettings}
              hostScope={LOCAL_SETTINGS_HOST_SCOPE}
              wslHostDistro={wslHostDistro}
              wslSupportedPlatform={terminal.localWslSupportedPlatform}
              wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
              wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
              wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
            />
          ) : (
            <AccountsPane
              settings={model.settings}
              updateSettings={model.updateSettings}
              hostScope={model.settingsHostScope}
              wslSupportedPlatform={terminal.runtimeWslSupportedPlatform}
              wslAvailable={terminal.windowsTerminalCapabilities.wslAvailable}
              wslDistros={terminal.windowsTerminalCapabilities.wslDistros}
              wslCapabilitiesLoading={terminal.windowsTerminalCapabilities.isLoading}
              accountOwnerPlatform={terminal.windowsTerminalCapabilities.hostPlatform}
            />
          )}
        </SettingsGroup>
      )}
    </SettingsSection>
  )
}

export function renderOrchestrationSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="orchestration"
      title={translate('auto.components.settings.Settings.00c3a7950d', 'Orchestration')}
      description={translate(
        'auto.components.settings.Settings.475980f53d',
        'Coordinate multiple coding agents through Quirky.'
      )}
      searchEntries={navigation.getSectionSearchEntries('orchestration')}
    >
      {view.isSectionMounted('orchestration') ? (
        <SettingsGroup bodyClassName="py-4">
          <OrchestrationPane
            settings={model.settings}
            hostScope={model.settingsHostScope}
            updateSettings={model.updateSettings}
          />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}

export function renderMcpServersSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="mcp-servers"
      title={translate('components.settings.mcpServers.title', 'MCP Servers')}
      description={translate(
        'components.settings.mcpServers.description',
        'Add an MCP server once and every Claude Code and Codex terminal on this host gets it. Saved headers, environment values and keys are encrypted at rest on the host.'
      )}
      searchEntries={navigation.getSectionSearchEntries('mcp-servers')}
    >
      {!view.isSectionMounted('mcp-servers') ? null : !model.settingsHostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <McpServersPane host={model.settingsHostScope.target} />
      )}
    </SettingsSection>
  )
}

export function renderPeersSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="peers"
      title={translate('components.settings.peers.title', 'Peers')}
      description={translate(
        'components.settings.peers.description',
        'Name a harness and model once, then consult or debate with it from any chat.'
      )}
      searchEntries={navigation.getSectionSearchEntries('peers')}
    >
      {view.isSectionMounted('peers') ? (
        <SettingsGroup bodyClassName="py-4">
          <PeersPane settings={model.settings} updateSettings={model.updateSettings} />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  )
}

export function renderLinearSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.linearConnected ? (
    <SettingsSection
      id="linear"
      title={translate('auto.components.settings.Settings.linearTitle', 'Linear')}
      description={translate(
        'auto.components.settings.Settings.linearDescription',
        'How Linear works in Quirky, setup checklist, agent skill, and example prompts.'
      )}
      searchEntries={navigation.getSectionSearchEntries('linear')}
    >
      {view.isSectionMounted('linear') ? (
        <SettingsGroup bodyClassName="py-4">
          <LinearAgentSkillPane />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  ) : null
}

export function renderDesktopCapabilitySettingsSections(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { interactions, model, navigation, view } = context
  const serverName = getSettingsHostServerName(model)
  return model.showDesktopOnlySettings ? (
    <>
      <SettingsSection
        id="computer-use"
        title={translate('auto.components.settings.Settings.c9841721cb', 'Computer Use')}
        description={translate(
          'auto.components.settings.Settings.7118953f14',
          'Enable agents to control any app on your computer.'
        )}
        searchEntries={navigation.getSectionSearchEntries('computer-use')}
      >
        {view.isSectionMounted('computer-use') ? (
          <SettingsGroup bodyClassName="py-4">
            <ComputerUsePane />
          </SettingsGroup>
        ) : null}
      </SettingsSection>

      <SettingsSection
        id="voice"
        title={translate('auto.components.settings.Settings.5063bb47a5', 'Voice')}
        description={
          serverName === null
            ? translate(
                'components.settings.voice.pageDescription',
                'Talk instead of typing in any pane.'
              )
            : translate(
                'components.settings.voice.localOnlyNotice',
                'Talk instead of typing in any pane. These settings apply to this computer only; {{host}} keeps its own.',
                { host: serverName }
              )
        }
        searchEntries={navigation.getSectionSearchEntries('voice')}
        bodyClassName="rounded-none border-0 bg-transparent p-0 shadow-none"
      >
        {view.isSectionMounted('voice') ? (
          <VoicePane
            settings={model.settings}
            updateSettings={model.updateSettings}
            writeSourceControlAiSettings={interactions.writeSourceControlAiSettingsOrThrow}
          />
        ) : null}
      </SettingsSection>
    </>
  ) : null
}
