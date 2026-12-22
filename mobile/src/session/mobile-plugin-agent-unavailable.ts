import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { translate } from '../i18n/mobile-i18n'
import type { MobileHostAgentFeedSnapshot } from './mobile-host-agent-feed'

export type MobilePluginAgentUnavailable = {
  reason: string
  /** Where to act, for what the desktop offers a button for and the phone can't do. */
  remedy?: string
  /** The plugin's own command; shown for the user to run, never run by Quirky. */
  install?: string
}

type Named = { name: string; host: string | null }

function programMissing({ name, host }: Named): string {
  return host === null
    ? translate('session.pluginAgent.programMissingNoHost', '{{name}} isn’t installed.', { name })
    : translate('session.pluginAgent.programMissing', '{{name}} isn’t installed on {{host}}.', {
        name,
        host
      })
}

function supportedVersionWords(supported: string): string {
  const range = /^>=(\S+) <(\S+)$/.exec(supported)
  return range
    ? translate('session.pluginAgent.versionRange', '{{from}} up to, but not including, {{to}}', {
        from: range[1],
        to: range[2]
      })
    : supported
}

function versionUnsupported(
  { name, host }: Named,
  found: string | undefined,
  supported: string | undefined
): string {
  if (!found || !supported) {
    return host === null
      ? translate(
          'session.pluginAgent.versionUnknownNoHost',
          'This version of {{name}} isn’t supported.',
          { name }
        )
      : translate(
          'session.pluginAgent.versionUnknown',
          'This version of {{name}} on {{host}} isn’t supported.',
          { name, host }
        )
  }
  const values = { name, found, supported: supportedVersionWords(supported) }
  return host === null
    ? translate(
        'session.pluginAgent.versionNoHost',
        '{{name}} {{found}} isn’t supported; this plugin needs {{supported}}.',
        values
      )
    : translate(
        'session.pluginAgent.version',
        '{{name}} {{found}} on {{host}} isn’t supported; this plugin needs {{supported}}.',
        { ...values, host }
      )
}

function approvalNeeded({ name, host }: Named): MobilePluginAgentUnavailable {
  return host === null
    ? {
        reason: translate(
          'session.pluginAgent.approvalNeededNoHost',
          '{{name}} needs your approval before it can run.',
          { name }
        ),
        remedy: translate(
          'session.pluginAgent.approveWhereNoHost',
          'To approve it, open Settings, Plugins on the computer running this chat, or run quirky plugin approve there.'
        )
      }
    : {
        reason: translate(
          'session.pluginAgent.approvalNeeded',
          '{{name}} needs your approval on {{host}} before it can run.',
          { name, host }
        ),
        remedy: translate(
          'session.pluginAgent.approveWhere',
          'To approve it, open Settings, Plugins on {{host}}, or run quirky plugin approve there.',
          { host }
        )
      }
}

function pluginOff({ name, host }: Named): MobilePluginAgentUnavailable {
  return host === null
    ? {
        reason: translate(
          'session.pluginAgent.pluginOffNoHost',
          'The {{name}} plugin is off or removed.',
          { name }
        ),
        remedy: translate(
          'session.pluginAgent.turnOnWhereNoHost',
          'To use it again, turn the plugin on in Settings, Plugins on the computer running this chat.'
        )
      }
    : {
        reason: translate(
          'session.pluginAgent.pluginOff',
          'The {{name}} plugin is off or removed on {{host}}.',
          { name, host }
        ),
        remedy: translate(
          'session.pluginAgent.turnOnWhere',
          'To use it again, turn the plugin on in Settings, Plugins on {{host}}.',
          { host }
        )
      }
}

function cannotStart({ name, host }: Named): string {
  return host === null
    ? translate('session.pluginAgent.refusedNoHost', '{{name}} can’t start.', { name })
    : translate('session.pluginAgent.refused', '{{name}} can’t start on {{host}}.', { name, host })
}

/** Why a plugin's agent can't run on the chat's host now, in the desktop footer's words, or null
 *  when nothing says it can't. A null `hostName` leaves the host out of every sentence. */
export function mobilePluginAgentUnavailable(args: {
  agent: string | null
  name: string
  hostName: string | null
  snapshot: MobileHostAgentFeedSnapshot | null
}): MobilePluginAgentUnavailable | null {
  const { agent, snapshot } = args
  if (!snapshot || !agent || !isPluginAgentId(agent)) {
    return null
  }
  const named = { name: args.name, host: args.hostName }
  const availability = snapshot.availability?.get(agent)
  const detail = availability?.detail
  const install = detail?.install ? { install: detail.install } : {}
  switch (detail?.kind) {
    case 'program-missing':
      return { reason: programMissing(named), ...install }
    case 'version-unsupported':
      return { reason: versionUnsupported(named, detail.found, detail.supported), ...install }
    case 'approval-needed':
      return approvalNeeded(named)
    case 'plugin-off':
      return pluginOff(named)
    case undefined:
      if (snapshot.agents && !snapshot.agents.has(agent) && availability?.state !== 'available') {
        return pluginOff(named)
      }
      return availability?.state === 'refused' ? { reason: cannotStart(named) } : null
  }
}
