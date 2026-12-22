import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { pluginAgentStatusReason } from '@/lib/plugin-agent-status'
import type { ComposerPluginAgent } from './composer-types'
import { PluginAgentInstallBox } from './PluginAgentInstallBox'

/** The mark beside an agent that came from a plugin. */
export function PluginAgentTag(): React.JSX.Element {
  return <Badge variant="outline">{translate('components.chat.pluginAgent.tag', 'plugin')}</Badge>
}

/** Whether a picker shows a plugin agent's state where its models would be. */
export function pluginAgentHidesModels(plugin: ComposerPluginAgent): boolean {
  return plugin.status !== null || plugin.models === 'loading' || plugin.models === 'signed-out'
}

/** What a picker shows under the agent list for one plugin agent: why it has no models to pick. */
export function PluginAgentPickerDetails({
  agentName,
  plugin
}: {
  agentName: string
  plugin: ComposerPluginAgent
}): React.JSX.Element | null {
  const { status, models, hostLabel } = plugin
  return (
    <div className="space-y-2 px-2 py-1">
      {status?.kind === 'program-missing' || status?.kind === 'version-unsupported' ? (
        <PluginAgentInstallBox
          agentName={agentName}
          hostLabel={hostLabel}
          status={status}
          onCheckAgain={plugin.checkAgain}
        />
      ) : status ? (
        <>
          <p className="text-xs">{pluginAgentStatusReason(status, agentName, hostLabel)}</p>
          {/* this window's Plugins page can't approve or enable for another computer */}
          {plugin.remote ? null : (
            <Button type="button" variant="outline" size="xs" onClick={plugin.openPlugins}>
              {translate('components.chat.pluginAgent.openPlugins', 'Open Plugins')}
            </Button>
          )}
        </>
      ) : models === 'loading' ? (
        <p role="status" className="text-xs text-muted-foreground">
          {translate(
            'components.chat.pluginAgent.askingModels',
            'Asking {{agent}} for its models…',
            {
              agent: agentName
            }
          )}
        </p>
      ) : models === 'signed-out' ? (
        <>
          <p className="text-xs">
            {translate(
              'components.chat.pluginAgent.signedOut',
              '{{agent}} has no signed-in provider. Sign in to {{agent}} in a terminal, then check again.',
              { agent: agentName }
            )}
          </p>
          <Button type="button" variant="outline" size="xs" onClick={plugin.checkAgain}>
            {translate('components.chat.pluginAgent.checkAgain', 'Check again')}
          </Button>
        </>
      ) : null}
      {plugin.remote ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.chat.pluginAgent.remoteCopy',
            '{{host}} has its own copy of the plugin and {{agent}}.',
            { host: hostLabel, agent: agentName }
          )}
        </p>
      ) : null}
    </div>
  )
}
