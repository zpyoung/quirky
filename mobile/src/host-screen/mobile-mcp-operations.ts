import { z } from 'zod'
import { McpServerWorkspacesSchema } from '../../../src/shared/mcp-servers/mcp-servers'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { RpcMethodName } from '../transport/rpc-params-contract'

const transport = z.enum(['http', 'command'])
const agentsOff = z.array(z.string())
const server = z.object({
  id: z.string(),
  name: z.string(),
  detail: z.string(),
  transport,
  secretNames: z.array(z.string()),
  targetSealed: z.boolean(),
  agentsOff,
  workspaces: McpServerWorkspacesSchema
})
const secret = z.object({ key: z.string(), configured: z.boolean() })
const changed = z.object({ server })

function operation<Method extends RpcMethodName, Value>(method: Method, result: z.ZodType<Value>) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: `mobile-mcp:${method}`,
      method,
      acceptance: 'require-result-or-throw',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('mobile-mcp', result)
    })
  )
}

export const mobileMcpList = operation(
  'mcpServers.list',
  z.object({
    servers: z.array(server),
    canSaveSecrets: z.boolean(),
    agentsOff,
    chatAgents: z.array(z.string()).optional()
  })
)
export const mobileMcpDetails = operation(
  'mcpServers.details',
  z.object({
    id: z.string(),
    version: z.string(),
    server: z.discriminatedUnion('transport', [
      z.object({
        name: z.string(),
        transport: z.literal('http'),
        url: z.string(),
        headers: z.array(secret)
      }),
      z.object({
        name: z.string(),
        transport: z.literal('command'),
        command: z.string(),
        args: z.array(z.string()),
        env: z.array(secret)
      })
    ])
  })
)
export const mobileMcpAdd = operation('mcpServers.add', changed)
export const mobileMcpUpdate = operation('mcpServers.update', changed)
export const mobileMcpRemove = operation('mcpServers.remove', z.object({ removed: z.string() }))
export const mobileMcpSetAgentDelivery = operation(
  'mcpServers.setAgentDelivery',
  z.object({ agentsOff })
)
export const mobileMcpSetAgentEnabled = operation('mcpServers.setAgentEnabled', changed)
export const mobileMcpSetWorkspaces = operation('mcpServers.setWorkspaces', changed)
