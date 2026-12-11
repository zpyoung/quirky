import { toast } from 'sonner'
import type { Repo } from '../../../../../shared/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host'
import {
  isMcpServerOnInWorkspace,
  type McpServer,
  type McpServerWorkspaces
} from '../../../../../shared/mcp-servers/mcp-servers'
import { translate } from '@/i18n/i18n'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import { setMcpServerWorkspaces } from '@/runtime/mcp-servers-client'
import { Switch } from '../../ui/switch'
import { useMcpServers } from './use-mcp-servers'

type WorkspaceMcpScope = 'repository' | 'folder'

/** `workspaces` with `key` switched on or off, leaving every other workspace as it was. */
function withWorkspace(
  workspaces: McpServerWorkspaces,
  key: string,
  on: boolean
): McpServerWorkspaces {
  const onList = workspaces.on.filter((other) => other !== key)
  const offList = workspaces.off.filter((other) => other !== key)
  if (on === workspaces.later) {
    return { ...workspaces, on: onList, off: offList }
  }
  return on
    ? { ...workspaces, on: [...onList, key], off: offList }
    : { ...workspaces, on: onList, off: [...offList, key] }
}

export function RepositoryMcpServersSection({ repo }: { repo: Repo }): React.JSX.Element | null {
  return (
    <WorkspaceMcpServersSection
      workspaceKey={repo.id}
      hostId={getRepoExecutionHostId(repo)}
      scope="repository"
    />
  )
}

export function WorkspaceMcpServersSection({
  workspaceKey,
  hostId,
  scope
}: {
  workspaceKey: string
  hostId: ExecutionHostId
  scope: WorkspaceMcpScope
}): React.JSX.Element | null {
  const executionHost = parseExecutionHostId(hostId)
  const host = runtimeTargetForOwnerEnvironment(
    executionHost?.kind === 'runtime' ? executionHost.environmentId : null
  )
  const { state } = useMcpServers(host)
  const overSsh = executionHost?.kind === 'ssh'

  if (state.status !== 'ready' || state.list.servers.length === 0) {
    return null
  }
  const toggle = (server: McpServer, on: boolean): void => {
    void setMcpServerWorkspaces(
      host,
      server.id,
      withWorkspace(server.workspaces, workspaceKey, on),
      server.workspaces
    ).catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
  }
  return (
    <section className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-semibold">
          {translate('components.settings.mcpServers.repoTitle', 'Host MCP servers')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {overSsh
            ? scope === 'folder'
              ? translate(
                  'components.settings.mcpServers.folderSsh',
                  'Agents in this folder run over SSH, so they don’t get the host’s MCP servers.'
                )
              : translate(
                  'components.settings.mcpServers.repoSsh',
                  'Agents in this repository run over SSH, so they don’t get the host’s MCP servers.'
                )
            : scope === 'folder'
              ? translate(
                  'components.settings.mcpServers.folderDescription',
                  'These switches take effect immediately for new agent sessions in this folder.'
                )
              : translate(
                  'components.settings.mcpServers.repoDescription',
                  'Claude Code and Codex terminals in this repository get the servers switched on here.'
                )}
        </p>
      </div>
      {overSsh
        ? null
        : state.list.servers.map((server) => (
            <label key={server.id} className="flex items-center justify-between gap-3 py-1">
              <span className="min-w-0">
                <span className="block truncate text-sm">{server.name}</span>
                <span className="block truncate font-mono text-xs text-muted-foreground">
                  {server.detail}
                </span>
              </span>
              <Switch
                checked={isMcpServerOnInWorkspace(server.workspaces, workspaceKey)}
                onCheckedChange={(checked) => toggle(server, checked)}
                aria-label={
                  scope === 'folder'
                    ? translate(
                        'components.settings.mcpServers.folderSwitch',
                        'Give {{name}} to agents in this folder',
                        { name: server.name }
                      )
                    : translate(
                        'components.settings.mcpServers.repoSwitch',
                        'Give {{name}} to agents in this repository',
                        { name: server.name }
                      )
                }
              />
            </label>
          ))}
    </section>
  )
}
