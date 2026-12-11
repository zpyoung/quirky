import { useCallback, useEffect, useState } from 'react'
import { ArrowDownToLine, Copy, Pencil, Plus, RefreshCw, Server, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  MCP_SERVER_AGENTS,
  type DiscoveredMcpServer,
  type McpServer
} from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { AgentIcon, getAgentLabel } from '@/lib/agent-catalog'
import {
  copyAgentMcpServer,
  discoverAgentMcpServers,
  mcpServerDetails,
  moveAgentMcpServer,
  removeMcpServer,
  setMcpAgentDelivery,
  setMcpServerAgentEnabled
} from '@/runtime/mcp-servers-client'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { McpServerEditorDialog, type McpServerEditorTarget } from './McpServerEditorDialog'
import { McpOAuthDialog } from './McpOAuthDialog'
import { McpAgentFileDelivery } from './McpAgentFileDelivery'
import { McpStaleTerminals } from './McpStaleTerminals'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useMcpServers } from './use-mcp-servers'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function workspacesSummary(server: McpServer): string {
  const { later, on, off } = server.workspaces
  if (later && off.length === 0) {
    return translate('components.settings.mcpServers.allWorkspaces', 'All workspaces')
  }
  if (later) {
    return translate(
      'components.settings.mcpServers.allButWorkspaces',
      'All workspaces but {{count}}',
      { count: off.length }
    )
  }
  return on.length === 0
    ? translate('components.settings.mcpServers.noWorkspaces', 'No workspaces')
    : translate('components.settings.mcpServers.someWorkspaces', '{{count}} workspaces', {
        count: on.length
      })
}

function ServerRow({
  server,
  host,
  agents,
  hostAgentsOff,
  canSaveSecrets,
  onEdit,
  onRemove,
  onSignIn,
  onSignOut
}: {
  server: McpServer
  host: RuntimeClientTarget
  agents: readonly string[]
  hostAgentsOff: readonly string[]
  canSaveSecrets: boolean
  onEdit: (server: McpServer) => void
  onRemove: (server: McpServer) => void
  onSignIn: (server: McpServer) => void
  onSignOut: (server: McpServer) => void
}): React.JSX.Element {
  const toggle = (agent: string, enabled: boolean): void => {
    void setMcpServerAgentEnabled(host, server.id, agent, enabled).catch((error: unknown) =>
      toast.error(errorText(error))
    )
  }
  return (
    <div className="group/mcp flex items-start gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-accent/60 focus-within:bg-accent/60">
      <Server className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{server.name}</span>
          <Badge variant="outline">
            {server.transport === 'http'
              ? translate('components.settings.mcpServers.badgeHttp', 'HTTP')
              : translate('components.settings.mcpServers.badgeCommand', 'Command')}
          </Badge>
          {server.targetSealed ? (
            <Badge variant="outline">
              {translate('components.settings.mcpServers.badgeKeySealed', 'Key encrypted')}
            </Badge>
          ) : null}
        </div>
        {server.detail ? (
          <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {server.detail}
          </div>
        ) : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {agents.filter(isTuiAgent).map((agent) => (
            <label key={agent} className="flex items-center gap-1.5">
              <AgentIcon agent={agent} size={12} />
              <span>{getAgentLabel(agent)}</span>
              <Switch
                checked={!server.agentsOff.includes(agent) && !hostAgentsOff.includes(agent)}
                disabled={hostAgentsOff.includes(agent)}
                onCheckedChange={(checked) => toggle(agent, checked)}
                aria-label={translate(
                  'components.settings.mcpServers.agentSwitch',
                  'Give {{name}} to {{agent}}',
                  { name: server.name, agent: getAgentLabel(agent) }
                )}
              />
            </label>
          ))}
          <span>{workspacesSummary(server)}</span>
        </div>
        {typeof server.oauthSignedIn === 'boolean' &&
        (canSaveSecrets || server.oauthSignedIn) &&
        !server.secretNames.some((name) => name.toLowerCase() === 'authorization') ? (
          <div className="mt-1 flex items-center gap-2">
            {server.oauthSignedIn ? (
              <Badge variant="secondary">
                {translate('components.settings.mcpServers.oauth.connected', 'Signed in')}
              </Badge>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => (server.oauthSignedIn ? onSignOut(server) : onSignIn(server))}
            >
              {server.oauthSignedIn
                ? translate('components.settings.mcpServers.oauth.signOut', 'Sign out')
                : translate('components.settings.mcpServers.oauth.signIn', 'Sign in')}
            </Button>
          </div>
        ) : null}
      </div>
      {/* Why can-hover: touch devices never hover, so the actions must stay visible there. */}
      <div className="flex shrink-0 items-center gap-0.5 transition-opacity can-hover:opacity-0 group-hover/mcp:opacity-100 group-focus-within/mcp:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.mcpServers.edit', 'Edit {{name}}', {
            name: server.name
          })}
          onClick={() => onEdit(server)}
        >
          <Pencil />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.mcpServers.remove', 'Remove {{name}}', {
            name: server.name
          })}
          onClick={() => onRemove(server)}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  )
}

function DiscoveredSection({ host }: { host: RuntimeClientTarget }): React.JSX.Element | null {
  const [servers, setServers] = useState<DiscoveredMcpServer[] | null>(null)
  const confirm = useConfirmationDialog()
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(() => {
    void discoverAgentMcpServers(host)
      .then(setServers)
      .catch(() => setServers([]))
  }, [host])

  useEffect(load, [load])

  const offered = servers?.filter((server) => !server.inHostList) ?? []
  if (offered.length === 0) {
    return null
  }
  const copy = (server: DiscoveredMcpServer): void => {
    setBusyKey(server.key)
    void copyAgentMcpServer(host, server.key)
      .then(() => load())
      .catch((error: unknown) => toast.error(errorText(error)))
      .finally(() => setBusyKey(null))
  }
  const move = async (server: DiscoveredMcpServer): Promise<void> => {
    if (
      !(await confirm({
        title: translate('components.settings.mcpServers.moveTitle', 'Move {{name}}?', {
          name: server.name
        }),
        description: translate(
          'components.settings.mcpServers.moveDescription',
          'Add this server to the host list and remove it from the agent configurations that contain it. Quirky keeps a private backup beside each edited file.'
        ),
        confirmLabel: translate('components.settings.mcpServers.move', 'Move')
      }))
    ) {
      return
    }
    setBusyKey(server.key)
    try {
      const moved = await moveAgentMcpServer(host, server.key)
      if (moved.failedSources > 0) {
        toast.warning(
          translate(
            'components.settings.mcpServers.moveIncomplete',
            'The server is on the host list. Quirky could not update every agent config. Check the original files and their backups.'
          )
        )
      }
      load()
    } catch (error) {
      toast.error(errorText(error))
    } finally {
      setBusyKey(null)
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">
          {translate('components.settings.mcpServers.fromAgents', 'In your agents’ own config')}
        </h4>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.mcpServers.refresh', 'Refresh')}
          onClick={load}
        >
          <RefreshCw />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.settings.mcpServers.fromAgentsHint',
          'Copy a server here to give it to every agent Quirky starts. The agent keeps its own copy.'
        )}
      </p>
      {offered.map((server) => (
        <div key={server.key} className="flex items-center gap-3 rounded-md px-2 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium">{server.name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {server.agents
                  .map((agent) => (isTuiAgent(agent) ? getAgentLabel(agent) : agent))
                  .join(', ')}
              </span>
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground">{server.detail}</div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyKey !== null}
            onClick={() => copy(server)}
          >
            <Copy />
            {translate('components.settings.mcpServers.copy', 'Copy')}
          </Button>
          {server.canMove ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyKey !== null}
              onClick={() => void move(server)}
            >
              <ArrowDownToLine />
              {translate('components.settings.mcpServers.move', 'Move')}
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  )
}

/**
 * Settings > MCP Servers: the chosen host's own server list, handed to the Claude Code and Codex
 * terminals it starts, with per-agent switches and a copy-in from agents' own configs.
 */
export function McpServersPane({ host }: { host: RuntimeClientTarget }): React.JSX.Element {
  const { state } = useMcpServers(host)
  const confirm = useConfirmationDialog()
  const [editor, setEditor] = useState<McpServerEditorTarget | null>(null)
  const [signInServer, setSignInServer] = useState<McpServer | null>(null)
  const closeSignIn = useCallback(() => setSignInServer(null), [])

  const signOut = async (server: McpServer): Promise<void> => {
    if (
      await confirm({
        title: translate(
          'components.settings.mcpServers.oauth.signOutTitle',
          'Sign out of {{name}}?',
          { name: server.name }
        ),
        description: translate(
          'components.settings.mcpServers.oauth.signOutDescription',
          'New connections will stop using the saved sign-in.'
        ),
        confirmLabel: translate('components.settings.mcpServers.oauth.signOut', 'Sign out')
      })
    ) {
      await callRuntimeRpc(host, 'mcpServers.oauth.signOut', { id: server.id }).catch(
        (error: unknown) => toast.error(errorText(error))
      )
    }
  }

  const edit = (server: McpServer): void => {
    void mcpServerDetails(host, server.id)
      .then((details) => setEditor({ kind: 'edit', details }))
      .catch((error: unknown) => toast.error(errorText(error)))
  }

  const remove = async (server: McpServer): Promise<void> => {
    const confirmed = await confirm({
      title: translate('components.settings.mcpServers.removeTitle', 'Remove "{{name}}"?', {
        name: server.name
      }),
      description:
        server.secretNames.length > 0 || server.oauthSignedIn
          ? translate(
              'components.settings.mcpServers.removeWithSecrets',
              'Agents stop getting this server, and its saved values are deleted from this host.'
            )
          : translate(
              'components.settings.mcpServers.removeDescription',
              'Agents Quirky starts stop getting this server.'
            ),
      confirmLabel: translate('components.settings.mcpServers.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    await removeMcpServer(host, server.id).catch((error: unknown) => toast.error(errorText(error)))
  }

  if (state.status === 'loading') {
    return (
      <p className="text-sm text-muted-foreground">
        {translate('components.settings.mcpServers.loading', 'Loading MCP servers…')}
      </p>
    )
  }
  if (state.status === 'unsupported') {
    return (
      <p className="text-sm text-muted-foreground">
        {translate(
          'components.settings.mcpServers.unsupported',
          'Update Quirky on this host to give its agents MCP servers.'
        )}
      </p>
    )
  }
  if (state.status === 'error') {
    return <p className="text-sm text-destructive">{state.message}</p>
  }
  const { servers, canSaveSecrets, agentsOff, chatAgents, terminalAgents } = state.list
  const agents = [...new Set([...(terminalAgents ?? MCP_SERVER_AGENTS), ...(chatAgents ?? [])])]
  const codexDeliveryLabel = chatAgents
    ? translate(
        'components.settings.mcpServers.codexChatDelivery',
        'Give these servers to Codex chats and terminals'
      )
    : translate(
        'components.settings.mcpServers.codexDelivery',
        'Give these servers to Codex terminals'
      )
  const codexOn = !agentsOff.includes('codex')
  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-sm">{codexDeliveryLabel}</span>
          <span className="block text-xs text-muted-foreground">
            {translate(
              'components.settings.mcpServers.codexDeliveryHint',
              'Codex panes that get them run without the shared Codex app-server.'
            )}
          </span>
        </span>
        <Switch
          checked={codexOn}
          onCheckedChange={(checked) =>
            void setMcpAgentDelivery(host, 'codex', checked).catch((error: unknown) =>
              toast.error(errorText(error))
            )
          }
          aria-label={codexDeliveryLabel}
        />
      </label>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium">
            {translate('components.settings.mcpServers.listTitle', 'Servers on this host')}
          </h4>
          <Button type="button" size="sm" onClick={() => setEditor({ kind: 'add' })}>
            <Plus />
            {translate('components.settings.mcpServers.addButton', 'Add server')}
          </Button>
        </div>
        {servers.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            {translate(
              'components.settings.mcpServers.empty',
              'No servers yet. Add one, or copy one from an agent below.'
            )}
          </p>
        ) : (
          servers.map((server) => (
            <ServerRow
              key={server.id}
              server={server}
              host={host}
              agents={agents}
              hostAgentsOff={agentsOff}
              canSaveSecrets={canSaveSecrets}
              onEdit={edit}
              onRemove={(target) => void remove(target)}
              onSignIn={setSignInServer}
              onSignOut={(target) => void signOut(target)}
            />
          ))
        )}
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.settings.mcpServers.workspacesHint',
            'Choose which repositories get a server in each repository’s settings. Agents already running keep the servers they started with.'
          )}
        </p>
      </div>
      <McpStaleTerminals
        key={host.kind === 'environment' ? `environment:${host.environmentId}` : 'local'}
        host={host}
        list={state.list}
      />
      {state.list.agentConfigDelivery?.length ? (
        <McpAgentFileDelivery host={host} configs={state.list.agentConfigDelivery} />
      ) : null}
      <DiscoveredSection host={host} />
      <McpServerEditorDialog
        target={editor}
        host={host}
        canSaveSecrets={canSaveSecrets}
        onClose={() => setEditor(null)}
      />
      {signInServer ? (
        <McpOAuthDialog host={host} server={signInServer} onClose={closeSignIn} />
      ) : null}
    </div>
  )
}
