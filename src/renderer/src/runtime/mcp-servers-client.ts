import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  MCP_SERVERS_RUNTIME_CAPABILITY,
  type DiscoveredMcpServer,
  type McpHostList,
  type McpServer,
  type McpServerDetails,
  type McpServerInput,
  type McpServerWorkspaces
} from '../../../shared/mcp-servers/mcp-servers'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'

export type McpPastePreview = {
  name: string
  transport: 'http' | 'command'
  detail: string
  secretNames: string[]
}

/** Whether the host answers mcpServers.*; an older host doesn't, so its page says to update it. */
export async function hostHasMcpServers(target: RuntimeClientTarget): Promise<boolean> {
  return target.kind === 'local'
    ? true
    : runtimeEnvironmentSupportsCapability(target.environmentId, MCP_SERVERS_RUNTIME_CAPABILITY)
}

export function listMcpServers(target: RuntimeClientTarget): Promise<McpHostList> {
  return callRuntimeRpc<McpHostList>(target, 'mcpServers.list')
}

export async function previewMcpPaste(
  target: RuntimeClientTarget,
  source: string
): Promise<McpPastePreview[]> {
  return (
    await callRuntimeRpc<{ servers: McpPastePreview[] }>(target, 'mcpServers.previewPaste', {
      source
    })
  ).servers
}

export async function addMcpServersFromPaste(
  target: RuntimeClientTarget,
  source: string,
  extra: { name?: string; workspaces?: McpServerWorkspaces } = {}
): Promise<McpServer[]> {
  return (
    await callRuntimeRpc<{ servers: McpServer[] }>(target, 'mcpServers.add', { source, ...extra })
  ).servers
}

export async function addMcpServer(
  target: RuntimeClientTarget,
  config: McpServerInput,
  workspaces?: McpServerWorkspaces
): Promise<McpServer> {
  return (
    await callRuntimeRpc<{ server: McpServer }>(target, 'mcpServers.add', {
      config,
      ...(workspaces ? { workspaces } : {})
    })
  ).server
}

export function mcpServerDetails(
  target: RuntimeClientTarget,
  id: string
): Promise<McpServerDetails> {
  return callRuntimeRpc<McpServerDetails>(target, 'mcpServers.details', { id })
}

export async function updateMcpServer(
  target: RuntimeClientTarget,
  id: string,
  version: string,
  config: McpServerInput
): Promise<McpServer> {
  return (
    await callRuntimeRpc<{ server: McpServer }>(target, 'mcpServers.update', {
      id,
      version,
      config
    })
  ).server
}

export async function removeMcpServer(target: RuntimeClientTarget, id: string): Promise<void> {
  await callRuntimeRpc(target, 'mcpServers.remove', { id })
}

export async function setMcpServerAgentEnabled(
  target: RuntimeClientTarget,
  id: string,
  agent: string,
  enabled: boolean
): Promise<McpServer> {
  return (
    await callRuntimeRpc<{ server: McpServer }>(target, 'mcpServers.setAgentEnabled', {
      id,
      agent,
      enabled
    })
  ).server
}

export async function setMcpServerWorkspaces(
  target: RuntimeClientTarget,
  id: string,
  workspaces: McpServerWorkspaces,
  base: McpServerWorkspaces
): Promise<McpServer> {
  return (
    await callRuntimeRpc<{ server: McpServer }>(target, 'mcpServers.setWorkspaces', {
      id,
      workspaces,
      base
    })
  ).server
}

export async function setMcpAgentDelivery(
  target: RuntimeClientTarget,
  agent: string,
  enabled: boolean
): Promise<string[]> {
  return (
    await callRuntimeRpc<{ agentsOff: string[] }>(target, 'mcpServers.setAgentDelivery', {
      agent,
      enabled
    })
  ).agentsOff
}

export async function discoverAgentMcpServers(
  target: RuntimeClientTarget
): Promise<DiscoveredMcpServer[]> {
  return (await callRuntimeRpc<{ servers: DiscoveredMcpServer[] }>(target, 'mcpServers.discover'))
    .servers
}

export async function copyAgentMcpServer(
  target: RuntimeClientTarget,
  key: string
): Promise<McpServer> {
  return (await callRuntimeRpc<{ server: McpServer }>(target, 'mcpServers.copy', { key })).server
}

export function moveAgentMcpServer(
  target: RuntimeClientTarget,
  key: string
): Promise<{ server: McpServer; failedSources: number }> {
  return callRuntimeRpc(target, 'mcpServers.move', { key })
}
