import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { chatProviderAgents, useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { usePluginAgentDirectoryVersion } from '@/lib/plugin-agent-directory'
import { usePluginChatViews, readPluginChatViewApi } from '@/lib/plugin-chat-view-directory'
import { pluginChatViewReasonText } from '@/lib/plugin-chat-view-reason'
import { isChatViewChoice } from '@/lib/plugin-chat-view-session-choice'
import { PLUGIN_CHAT_VIEW_SETTINGS_ID } from '@/lib/plugin-chat-view-settings-target'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { loadHostStructuredAgents } from '@/runtime/host-structured-agents'
import { ensureLocalRuntimeCapabilities } from '@/runtime/local-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import { Badge } from '../ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import {
  pluginChatViewAgentRows,
  usePluginChatViewShortfalls,
  type PluginChatViewAgentRow
} from './plugin-chat-view-settings-rows'
import { usePluginApprovalRequest } from './plugin-approval-request'
import { SettingsRow } from './SettingsFormControls'
import { SettingsGroup } from './SettingsGroup'

function RowNote({ row }: { row: PluginChatViewAgentRow }): React.JSX.Element | null {
  const { problem, defaultView, isDefault } = row
  if (!problem) {
    return isDefault && defaultView ? (
      <span>
        {translate(
          'auto.components.settings.PluginChatViews.ownView',
          'Uses its own view unless you change it'
        )}
      </span>
    ) : null
  }
  const { entry, reason } = problem
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span>{pluginChatViewReasonText(reason, entry.pluginName, 'these-chats')}</span>
      {reason === 'pending' || reason === 'declined' || reason === 'changed' ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() =>
            usePluginApprovalRequest.setState({
              request: { pluginKey: entry.pluginKey, subject: { kind: 'view', id: entry.viewId } }
            })
          }
        >
          {translate('auto.components.settings.PluginApproval.review', 'Review')}
        </Button>
      ) : null}
      {reason === 'froze' || reason === 'crashed-window' ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void readPluginChatViewApi()?.turnOnChatView(entry.viewKey)}
        >
          {translate('components.chatPlugin.pluginView.turnOn', 'Turn view on')}
        </Button>
      ) : null}
    </span>
  )
}

/** Which chat view draws each agent's chat tabs on this computer. */
export function PluginChatViewSettings({
  settings,
  updateSettings,
  onBrowse
}: {
  settings: Pick<GlobalSettings, 'chatViewByAgent'>
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  onBrowse: () => void
}): React.JSX.Element {
  const { loaded, views } = usePluginChatViews()
  const shortfalls = usePluginChatViewShortfalls(views)
  useHostStructuredAgentsVersion()
  usePluginAgentDirectoryVersion()
  useEffect(() => {
    void ensureLocalRuntimeCapabilities().then((capabilities) =>
      loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
    )
  }, [])
  const rows = pluginChatViewAgentRows({
    agents: chatProviderAgents(LOCAL_EXECUTION_HOST_ID, undefined),
    views,
    chosen: settings.chatViewByAgent,
    shortfalls
  })
  const builtIn = translate('components.chatPlugin.pluginView.builtIn', 'Built-in')

  return (
    <SettingsGroup
      id={PLUGIN_CHAT_VIEW_SETTINGS_ID}
      title={translate('auto.components.settings.PluginChatViews.title', 'Chat views')}
      description={translate(
        'auto.components.settings.PluginChatViews.description',
        'Choose which view draws each agent’s chat tabs on this Mac, including chats on remote hosts.'
      )}
    >
      {loaded && views.length === 0 ? (
        <div data-settings-row="" className="flex flex-col items-start gap-2 py-3">
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.PluginChatViews.empty',
              'No plugin on this Mac adds a chat view. Every chat uses the built-in one.'
            )}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onBrowse}>
            {translate('auto.components.settings.PluginChatViews.browse', 'Browse plugins')}
          </Button>
        </div>
      ) : null}
      {views.length > 0
        ? rows.map((row) => {
            const name = structuredAgentLabel(row.agent, LOCAL_EXECUTION_HOST_ID)
            const note = <RowNote row={row} />
            return (
              <SettingsRow
                key={row.agent}
                label={
                  <span className="flex items-center gap-1.5">
                    {name}
                    {isPluginAgentId(row.agent) ? (
                      <Badge variant="outline" className="text-muted-foreground">
                        {translate('auto.components.settings.PluginChatViews.plugin', 'plugin')}
                      </Badge>
                    ) : null}
                  </span>
                }
                description={row.problem || (row.isDefault && row.defaultView) ? note : undefined}
                control={
                  <Select
                    value={views.some((view) => view.viewKey === row.value) ? row.value : 'builtin'}
                    onValueChange={(value) => {
                      if (isChatViewChoice(value)) {
                        void updateSettings({
                          chatViewByAgent: { ...settings.chatViewByAgent, [row.agent]: value }
                        })
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-48"
                      aria-label={translate(
                        'auto.components.settings.PluginChatViews.viewFor',
                        'Chat view for {{agent}}',
                        { agent: name }
                      )}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="builtin">{builtIn}</SelectItem>
                      {views.map((view) => (
                        <SelectItem key={view.viewKey} value={view.viewKey}>
                          {translate(
                            'auto.components.settings.PluginChatViews.pluginOption',
                            '{{title}} (plugin)',
                            { title: view.title }
                          )}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                }
              />
            )
          })
        : null}
      <p data-settings-row="" className="py-3 text-xs text-muted-foreground">
        {translate(
          'auto.components.settings.PluginChatViews.others',
          'Avatar and paired phones always use their own views.'
        )}
      </p>
    </SettingsGroup>
  )
}
