import { DeveloperPermissionsPane } from './DeveloperPermissionsPane'
import { RuntimeEnvironmentsPane } from './RuntimeEnvironmentsPane'
import { RuntimeServersHeaderActions } from './runtime-servers-header-actions'
import { RuntimeServersPageProvider } from './runtime-servers-page-context'
import { SshPane } from './SshPane'
import { SshHostsHeaderSlot, SshHostsHeaderSlotProvider } from './ssh-hosts-header-slot'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSection } from './SettingsSection'
import { translate } from '@/i18n/i18n'
import type { SettingsRenderContext } from './settings-render-context'

export function renderServersSettingsSection(context: SettingsRenderContext): React.JSX.Element {
  const { model, navigation, view } = context
  const mounted = view.isSectionMounted('servers')
  return (
    <RuntimeServersPageProvider>
      <SettingsSection
        id="servers"
        title={translate('auto.components.settings.Settings.bd0181eeca', 'Remote Quirky Servers')}
        description={
          model.isWebClient
            ? translate(
                'auto.components.settings.Settings.7686cb5c36',
                'Connect this browser to a saved Quirky server.'
              )
            : translate(
                'auto.components.settings.Settings.remoteServersDescription',
                'Run Quirky on another machine and work on it from here.'
              )
        }
        searchEntries={navigation.getSectionSearchEntries('servers')}
        headerAction={
          mounted ? (
            <RuntimeServersHeaderActions canGeneratePairingUrl={!model.isWebClient} />
          ) : undefined
        }
      >
        {mounted ? (
          <RuntimeEnvironmentsPane
            settings={model.settings}
            setActiveRuntimeEnvironmentPreference={model.setActiveRuntimeEnvironmentPreference}
            canGeneratePairingUrl={!model.isWebClient}
            allowLocalRuntime={!model.isWebClient}
            addServerIntentSignal={model.remoteServerAddIntentSignal}
          />
        ) : null}
      </SettingsSection>
    </RuntimeServersPageProvider>
  )
}

export function renderSshSettingsSection(context: SettingsRenderContext): React.JSX.Element | null {
  const { model, navigation, view } = context
  const mounted = view.isSectionMounted('ssh')
  return model.showDesktopOnlySettings ? (
    <SshHostsHeaderSlotProvider>
      <SettingsSection
        id="ssh"
        title={translate('auto.components.settings.Settings.9b02492d1f', 'SSH Hosts')}
        description={translate(
          'auto.components.settings.Settings.c2ee313198',
          'Use existing machines over SSH for files, terminals, Git, and workspaces.'
        )}
        searchEntries={navigation.getSectionSearchEntries('ssh')}
        headerAction={mounted ? <SshHostsHeaderSlot /> : undefined}
      >
        {mounted ? <SshPane addTargetIntentSignal={model.sshHostAddIntentSignal} /> : null}
      </SettingsSection>
    </SshHostsHeaderSlotProvider>
  ) : null
}

export function renderDeveloperPermissionsSettingsSection(
  context: SettingsRenderContext
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.showDesktopOnlySettings && model.isMac ? (
    <SettingsSection
      id="developer-permissions"
      title={translate('auto.components.settings.Settings.65660d4548', 'macOS Permissions')}
      description={translate(
        'auto.components.settings.Settings.9b83cc62c2',
        'macOS privacy access for terminal-launched developer tools.'
      )}
      searchEntries={navigation.getSectionSearchEntries('developer-permissions')}
    >
      {view.isSectionMounted('developer-permissions') ? (
        <SettingsGroup bodyClassName="py-4">
          <DeveloperPermissionsPane />
        </SettingsGroup>
      ) : null}
    </SettingsSection>
  ) : null
}
