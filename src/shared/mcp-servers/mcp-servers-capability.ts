/** Hosts that answer `mcpServers.*`; an older host has none, so clients hide the page for it. */
export const MCP_SERVERS_RUNTIME_CAPABILITY = 'mcp-servers.v1' as const

/** This host delivers its registry to native chats, not just to terminal agents. */
export const CHAT_HOST_MCP_RUNTIME_CAPABILITY = 'agent-session.host-mcp.v1' as const
