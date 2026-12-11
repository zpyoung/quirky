import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../ipc/filesystem/local-regular-file-read'
import { MAX_AGENT_MCP_CONFIG_BYTES } from './agent-mcp-config-read'
import { agentMcpConfigHasName } from './mcp-agent-file-edit'
import { mcpAgentFileAuthorized, readMcpAgentFileGrants } from './mcp-agent-file-grants'
import {
  isMcpAgentConfigDeliveryAgent,
  projectMcpAgentConfigPath
} from './mcp-agent-file-locations'
import { readMcpHostListFile } from './mcp-host-list-file'

export async function mayConnectFromMcpAgentFile(
  runtime: Pick<QuirkyRuntimeService, 'showTerminalWorkspaceLaunchScope'>,
  request: {
    agent: string
    id: string
    workspaceId: string | null
    agentFile: { proof: string; workspaceSeal: string }
  }
): Promise<boolean> {
  const { agent, id, workspaceId, agentFile } = request
  if (!isMcpAgentConfigDeliveryAgent(agent)) {
    return false
  }
  try {
    const grant = (await readMcpAgentFileGrants()).get(agent)
    if (
      !grant ||
      !mcpAgentFileAuthorized(grant, id, agentFile.proof, workspaceId, agentFile.workspaceSeal)
    ) {
      return false
    }
    if (workspaceId === null) {
      return true
    }
    const workspace = await runtime.showTerminalWorkspaceLaunchScope(`id:${workspaceId}`)
    const { servers } = await readMcpHostListFile()
    const bundled = servers.find((server) => server.id === id)
    if (!bundled || workspace.id !== workspaceId || workspace.connectionId) {
      return false
    }
    try {
      const { handle, stats } = await openLocalRegularFile(
        projectMcpAgentConfigPath(agent, workspace.path)
      )
      try {
        const bytes = await readLocalFileBounded(handle, MAX_AGENT_MCP_CONFIG_BYTES, stats.size)
        return agentMcpConfigHasName(agent, bytes.toString('utf8'), bundled.name) === false
      } finally {
        await handle.close()
      }
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ENOENT'
    }
  } catch {
    return false
  }
}
