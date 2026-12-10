import type { HandlerGroup } from './handler-group-manifest'

export const MCP_HANDLER_GROUP: HandlerGroup = {
  name: 'mcp',
  keys: ['mcp list', 'mcp connect'],
  load: async () => (await import('./handlers/mcp.js')).MCP_HANDLERS
}
