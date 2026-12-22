import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import type { AgentSessionRegisteredAgent } from '../../../shared/agent-session-registered-agents'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import { translate } from '@/i18n/i18n'

/** Why a plugin's agent can't run on a host. */
export type PluginAgentStatus =
  | { kind: 'program-missing'; install?: string }
  | { kind: 'version-unsupported'; found?: string; supported?: string; install?: string }
  | { kind: 'approval-needed' }
  | { kind: 'plugin-off' }

/**
 * Null for a built-in agent and for one that can run, or whose host has not said it can't. `listed`
 * and `verdicts` are absent until the host has answered.
 */
export function pluginAgentStatus(input: {
  agent: string
  listed: readonly AgentSessionRegisteredAgent[] | undefined
  verdicts: ReadonlyMap<string, AgentSessionAgentAvailability> | null
}): PluginAgentStatus | null {
  const { agent, listed, verdicts } = input
  if (!isPluginAgentId(agent)) {
    return null
  }
  const verdict = verdicts?.get(agent)
  const detail = verdict?.detail
  if (detail) {
    const install = detail.install ? { install: detail.install } : {}
    switch (detail.kind) {
      case 'program-missing':
        return { kind: 'program-missing', ...install }
      case 'version-unsupported':
        return {
          kind: 'version-unsupported',
          ...(detail.found ? { found: detail.found } : {}),
          ...(detail.supported ? { supported: detail.supported } : {}),
          ...install
        }
      case 'approval-needed':
        return { kind: 'approval-needed' }
      case 'plugin-off':
        return { kind: 'plugin-off' }
    }
  }
  const gone = listed !== undefined && !listed.some((row) => row.agent === agent)
  return gone && verdict?.state !== 'available' ? { kind: 'plugin-off' } : null
}

/** The range a plugin supports, in words for the common "from, below" form. */
export function supportedVersionWords(supported: string): string {
  const range = /^>=(\S+) <(\S+)$/.exec(supported)
  return range
    ? translate(
        'components.chat.pluginAgent.versionRange',
        '{{from}} up to, but not including, {{to}}',
        { from: range[1], to: range[2] }
      )
    : supported
}

/** The few words under an agent's picker row. */
export function pluginAgentStatusSummary(status: PluginAgentStatus, host: string): string {
  switch (status.kind) {
    case 'program-missing':
      return translate(
        'components.chat.pluginAgent.notInstalledSummary',
        'not installed on {{host}}',
        {
          host
        }
      )
    case 'version-unsupported':
      return status.found
        ? translate(
            'components.chat.pluginAgent.versionSummary',
            'version {{version}} isn’t supported',
            { version: status.found }
          )
        : translate(
            'components.chat.pluginAgent.unknownVersionSummary',
            'this version isn’t supported'
          )
    case 'approval-needed':
      return translate('components.chat.pluginAgent.approvalSummary', 'needs your approval')
    case 'plugin-off':
      return translate('components.chat.pluginAgent.offSummary', 'its plugin is off')
  }
}

/** The one sentence saying why the agent can't run on `host`. */
export function pluginAgentStatusReason(
  status: PluginAgentStatus,
  agent: string,
  host: string
): string {
  switch (status.kind) {
    case 'program-missing':
      return translate(
        'components.chat.pluginAgent.notInstalled',
        '{{agent}} isn’t installed on {{host}}.',
        { agent, host }
      )
    case 'version-unsupported': {
      if (!status.found || !status.supported) {
        return translate(
          'components.chat.pluginAgent.unknownVersion',
          'This version of {{agent}} on {{host}} isn’t supported.',
          { agent, host }
        )
      }
      return translate(
        'components.chat.pluginAgent.version',
        '{{agent}} {{version}} on {{host}} isn’t supported; this plugin needs {{supported}}.',
        { agent, host, supported: supportedVersionWords(status.supported), version: status.found }
      )
    }
    case 'approval-needed':
      return translate(
        'components.chat.pluginAgent.approval',
        '{{agent}} needs your approval on {{host}} before it can run.',
        { agent, host }
      )
    case 'plugin-off':
      return translate(
        'components.chat.pluginAgent.off',
        'The {{agent}} plugin is off or removed on {{host}}.',
        { agent, host }
      )
  }
}
