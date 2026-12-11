import { translate } from '@/i18n/i18n'
import { getLocalExecutionHostLabel } from '../../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

/** Which host a provider card or budget belongs to, and how to change it. */
export type ProviderHostScope = {
  label: string
  description: string
}

/** Unloaded or removed servers get a bare label: the environment ID is a UUID, not a name. */
function remoteServerScopeLabel(serverName: string | null): string {
  const name = serverName?.trim()
  return name
    ? translate(
        'auto.components.settings.providerAccountScope.remoteServer',
        'Remote server: {{value0}}',
        {
          value0: name
        }
      )
    : translate(
        'auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed',
        'Remote server'
      )
}

function providerHostScopeLabel(target: RuntimeClientTarget, serverName: string | null): string {
  return target.kind === 'environment'
    ? remoteServerScopeLabel(serverName)
    : getLocalExecutionHostLabel()
}

/** Accounts-pane scope while a remote server owns the roster (#8186). */
export function getRemoteAccountsPaneScope(serverName: string | null): ProviderHostScope {
  return {
    label: remoteServerScopeLabel(serverName),
    description: translate(
      'auto.components.settings.AccountsPane.remoteScopeLocalAccountsKeptHostPicker',
      'Accounts managed on this desktop are unchanged. Choose this computer in the Host menu at the top of Settings to view them.'
    )
  }
}

export function getProviderAccountScope(
  target: RuntimeClientTarget,
  serverName: string | null,
  followsSettingsHost = false
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, serverName),
    description: followsSettingsHost
      ? translate(
          'auto.components.settings.providerAccountScope.credentialsSettingsHost',
          'Credentials and account checks belong to the selected host. To use another host, choose it in the Host menu at the top of Settings.'
        )
      : target.kind === 'environment'
        ? translate(
            'auto.components.settings.providerAccountScope.remoteServerCredentialsNewProjects',
            'Credentials and account checks for this provider are owned by this remote server. To use another host, change Settings > Remote Quirky Servers > New projects open on.'
          )
        : translate(
            'auto.components.settings.providerAccountScope.localCredentialsNewProjects',
            'Credentials and account checks for this provider are owned by this desktop client. To use a server, change Settings > Remote Quirky Servers > New projects open on.'
          )
  }
}

/** Names the host a preflight card's status came from, including when it follows the open workspace. */
export function getPreflightHostScope(
  host: { target: RuntimeClientTarget; followsWorkspace: boolean } | null,
  fallbackScope: ProviderHostScope,
  hostServerName: string | null = null
): ProviderHostScope {
  if (!host) {
    return fallbackScope
  }
  const label = providerHostScopeLabel(host.target, hostServerName)
  return host.followsWorkspace
    ? {
        label,
        description: translate(
          'auto.components.settings.cli.source.control.integration.cards.scopeFollowsWorkspace',
          'Checked with the CLI on the host that runs the open workspace.'
        )
      }
    : { label, description: fallbackScope.description }
}

export function getProviderRateLimitScope(
  target: RuntimeClientTarget,
  serverName: string | null,
  providerLabel: string
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, serverName),
    description:
      target.kind === 'environment'
        ? translate(
            'auto.components.settings.providerAccountScope.remoteServerRateLimit',
            '{{value0}} API budget is fetched from the CLI on this remote server. Choose another host in the Host menu at the top of Settings to see its budget.',
            { value0: providerLabel }
          )
        : translate(
            'auto.components.settings.providerAccountScope.localRateLimit',
            '{{value0}} API budget is fetched from the CLI on this desktop client. Choose a server in the Host menu at the top of Settings to see its budget.',
            { value0: providerLabel }
          )
  }
}
