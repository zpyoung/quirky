import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { translate } from '../i18n/mobile-i18n'
import type { MobileHostAgentFeedSnapshot } from './mobile-host-agent-feed'

export type MobilePluginAgentUnavailable = {
  reason: string
  /** The plugin's own command; shown for the user to run, never run by Quirky. */
  install?: string
}

/** Why a plugin's agent can't run on this host now, or null when nothing says it can't. */
export function mobilePluginAgentUnavailable(args: {
  agent: string | null
  name: string
  hostName: string
  snapshot: MobileHostAgentFeedSnapshot | null
}): MobilePluginAgentUnavailable | null {
  const { agent, snapshot } = args
  if (!snapshot || !agent || !isPluginAgentId(agent)) {
    return null
  }
  const values = { name: args.name, host: args.hostName }
  const availability = snapshot.availability?.get(agent)
  if (availability?.state !== 'refused') {
    return snapshot.agents && !snapshot.agents.has(agent)
      ? {
          reason: translate(
            'session.pluginAgent.absent',
            "{{name}} isn't available on {{host}}.",
            values
          )
        }
      : null
  }
  const { detail } = availability
  const install = detail?.install ? { install: detail.install } : {}
  switch (detail?.kind) {
    case 'program-missing':
      return {
        reason: translate(
          'session.pluginAgent.programMissing',
          "{{name}} isn't installed on {{host}}.",
          values
        ),
        ...install
      }
    case 'version-unsupported':
      return {
        reason:
          detail.found && detail.supported
            ? translate(
                'session.pluginAgent.version',
                "{{name}} {{found}} isn't supported on {{host}}. This plugin supports {{supported}}.",
                { ...values, found: detail.found, supported: detail.supported }
              )
            : translate(
                'session.pluginAgent.versionUnknown',
                "This version of {{name}} on {{host}} isn't supported.",
                values
              ),
        ...install
      }
    case 'approval-needed':
      return {
        reason: translate(
          'session.pluginAgent.approvalNeeded',
          '{{name}} needs approval on {{host}}.',
          values
        )
      }
    case 'plugin-off':
      return {
        reason: translate(
          'session.pluginAgent.pluginOff',
          'The {{name}} plugin is off on {{host}}.',
          values
        )
      }
    case undefined:
      return {
        reason: translate(
          'session.pluginAgent.refused',
          "{{name}} can't start on {{host}}.",
          values
        )
      }
  }
}
