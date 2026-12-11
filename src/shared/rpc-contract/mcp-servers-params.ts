import { z } from 'zod'
import {
  MCP_AGENT_CONFIG_DELIVERY,
  MCP_SERVER_AGENT_PATTERN,
  MCP_SERVER_ID_PATTERN,
  MCP_SERVER_NAME_PATTERN,
  McpServerInputSchema,
  McpServerWorkspacesSchema
} from '../mcp-servers/mcp-servers'

/** The desktop window's channel for `mcpServersChanged` on its own host. */
export const MCP_SERVERS_CHANGED_IPC_CHANNEL = 'mcp-servers:changed'

const ServerId = z.string().regex(MCP_SERVER_ID_PATTERN, 'Name a server by its id')
const Agent = z.string().regex(MCP_SERVER_AGENT_PATTERN, 'Name an agent by its id')

// A server's URL or start command, an mcpServers block, or `claude/codex mcp add` lines.
const PasteSource = z
  .string()
  .trim()
  .min(1, 'Paste a URL or the command that starts the server')
  .max(65_536)

// `workspaces`: where it's on from the start (a repo's "Add a server for this repo"); all without it.
export const McpServerAdd = z.union([
  // `name` renames a paste that names one server; a paste naming several adds each.
  z.strictObject({
    source: PasteSource,
    name: z.string().regex(MCP_SERVER_NAME_PATTERN).optional(),
    workspaces: McpServerWorkspacesSchema.optional()
  }),
  z.strictObject({
    config: McpServerInputSchema,
    workspaces: McpServerWorkspacesSchema.optional()
  })
])
export type McpServerAddParams = z.infer<typeof McpServerAdd>

export const McpServerPreviewPaste = z.strictObject({ source: PasteSource })

export const McpServerUpdate = z.strictObject({
  id: ServerId,
  version: z.string().regex(/^[a-f0-9]{64}$/),
  config: McpServerInputSchema
})

export const McpServerTarget = z.object({ id: ServerId })

export const McpServerOAuthStart = McpServerTarget.extend({
  issuer: z.string().trim().min(1).max(2048).optional()
}).strict()
export const McpServerOAuthAttempt = z.strictObject({ attemptId: ServerId })
export const McpServerOAuthFinish = McpServerOAuthAttempt.extend({
  redirect: z.string().min(1).max(16_384)
})

export const McpServerSetAgentEnabled = z.object({
  id: ServerId,
  agent: Agent,
  enabled: z.boolean()
})

export const McpServerSetAgentDelivery = z.object({ agent: Agent, enabled: z.boolean() })

// `base` is the choice the edit was made from, so the host writes only what changed.
export const McpServerSetWorkspaces = z.object({
  id: ServerId,
  workspaces: McpServerWorkspacesSchema,
  base: McpServerWorkspacesSchema.optional()
})

// `key`: a discovered server's, from mcpServers.discover.
export const McpServerCopy = z.object({ key: z.string().min(1).max(512) })

// `quirky mcp connect` in an agent's MCP config: the workspace its session runs in (null for none).
export const McpServerConnect = z.strictObject({
  id: ServerId,
  agent: Agent,
  workspaceId: z.string().min(1).max(4096).nullable(),
  agentFile: z
    .strictObject({
      proof: z.string().regex(/^[A-Za-z0-9_-]{1,96}\.[a-f0-9]{64}$/),
      workspaceSeal: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .optional()
})

export const McpServerSessionRestartCheck = z.strictObject({
  handle: z.string().min(1).max(512),
  incarnationId: z.string().min(1).max(512)
})

export const McpServerSetAgentConfigDelivery = z.strictObject({
  agent: z.enum(MCP_AGENT_CONFIG_DELIVERY),
  path: z.string().min(1).max(4096),
  enabled: z.boolean()
})
