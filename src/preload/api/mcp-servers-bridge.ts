import { ipcRenderer } from 'electron'
import { MCP_SERVERS_CHANGED_IPC_CHANNEL } from '../../shared/rpc-contract/mcp-servers-params'

export type McpServersApi = {
  /** Subscribes to writes to this window's own host's MCP server list. */
  onChanged: (callback: () => void) => () => void
}

export const mcpServersApi: McpServersApi = {
  onChanged: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(MCP_SERVERS_CHANGED_IPC_CHANNEL, listener)
    return () => ipcRenderer.removeListener(MCP_SERVERS_CHANGED_IPC_CHANNEL, listener)
  }
}
