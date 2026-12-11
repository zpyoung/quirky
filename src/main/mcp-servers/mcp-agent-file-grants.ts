import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MCP_AGENT_CONFIG_DELIVERY,
  type McpAgentConfigDeliveryAgent
} from '../../shared/mcp-servers/mcp-servers'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'
import { withFileTransactionLock } from '../file-transaction-lock'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../ipc/filesystem/local-regular-file-read'
import { mcpHostListFolder } from './mcp-host-list-file'

const grantsSchema = z.object({
  version: z.literal(1),
  grants: z
    .array(
      z.object({
        agent: z.enum(MCP_AGENT_CONFIG_DELIVERY),
        enabled: z.boolean(),
        path: z.string().min(1).max(4096),
        secret: z.string().regex(/^[a-f0-9]{64}$/),
        directoryIdentity: z.string().min(1).max(128),
        launcher: z.string().min(1).max(4096),
        userDataPath: z.string().min(1).max(4096),
        needsReview: z.boolean().optional()
      })
    )
    .max(MCP_AGENT_CONFIG_DELIVERY.length)
})

export type McpAgentFileGrant = z.infer<typeof grantsSchema>['grants'][number]
export type McpAgentFileGrantState = Map<McpAgentConfigDeliveryAgent, McpAgentFileGrant>

const grantsPath = (): string => join(mcpHostListFolder(), 'agent-file-grants.json')
export async function readMcpAgentFileGrants(path = grantsPath()): Promise<McpAgentFileGrantState> {
  let opened
  try {
    opened = await openLocalRegularFile(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return new Map()
    }
    throw error
  }
  const { handle, stats } = opened
  try {
    const bytes = await readLocalFileBounded(handle, 128 * 1024, stats.size)
    const { grants } = grantsSchema.parse(JSON.parse(bytes.toString('utf8')))
    return new Map(grants.map((grant) => [grant.agent, grant]))
  } finally {
    await handle.close()
  }
}

export function editMcpAgentFileGrants<T>(
  edit: (grants: McpAgentFileGrantState, save: () => Promise<void>) => Promise<T>
): Promise<T> {
  const path = grantsPath()
  return withFileTransactionLock(path, async () => {
    const grants = await readMcpAgentFileGrants(path)
    return edit(grants, () =>
      writeFileDurable(
        durableWriteTempPath(path),
        path,
        JSON.stringify({ version: 1, grants: [...grants.values()] }),
        0o600
      )
    )
  })
}

export function createMcpAgentFileGrant(
  input: Omit<McpAgentFileGrant, 'secret' | 'needsReview'>
): McpAgentFileGrant {
  return { ...input, secret: randomBytes(32).toString('hex') }
}

function mac(grant: McpAgentFileGrant, key: readonly (string | null)[]): string {
  return createHmac('sha256', grant.secret)
    .update(JSON.stringify([grant.agent, ...key]))
    .digest('hex')
}

export function mcpAgentFileProof(grant: McpAgentFileGrant, key: string, id: string): string {
  return `${key}.${mac(grant, ['entry', key, id])}`
}

export function mcpAgentWorkspaceSeal(
  grant: McpAgentFileGrant,
  workspaceId: string | null
): string {
  return mac(grant, ['workspace', workspaceId])
}

export function mcpAgentFileAuthorized(
  grant: McpAgentFileGrant,
  id: string,
  fileProof: string,
  workspaceId: string | null,
  workspaceSeal: string
): boolean {
  const key = fileProof.split('.')[0]
  return (
    grant.enabled &&
    !!key &&
    mcpAgentFileProof(grant, key, id) === fileProof &&
    /^[a-f0-9]{64}$/.test(workspaceSeal) &&
    timingSafeEqual(
      Buffer.from(workspaceSeal, 'hex'),
      Buffer.from(mcpAgentWorkspaceSeal(grant, workspaceId), 'hex')
    )
  )
}
