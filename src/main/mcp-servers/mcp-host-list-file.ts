// The host's MCP server list on disk: one 0600 JSON file under the user data folder. Saved header
// and env values sit in it only as SecretStore ciphertext, so the file never holds one in the clear.
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment } from '../../shared/app-environment'
import {
  ALL_MCP_SERVER_WORKSPACES,
  MCP_SERVER_AGENT_PATTERN,
  MCP_SERVER_ID_PATTERN,
  McpServerWorkspacesSchema,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import { durableWriteTempPath, renameDurable } from '../durable-file-write'
import { withFileTransactionLock } from '../file-transaction-lock'

const FILE_NAME = 'servers.json'

/** `<userData>/mcp-servers`, or the folder a test names. */
export function mcpHostListFolder(): string {
  return join(getAppEnvironment().getPath('userData'), 'mcp-servers')
}

const NO_WORKSPACES: McpServerWorkspaces = { later: false, on: [], off: [] }

const Ciphertexts = z.record(z.string(), z.string())

const StoredEntrySchema = z.union([
  z.object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    secrets: Ciphertexts.optional(),
    sealedTarget: z.string().optional(),
    sealedOAuth: z
      .string()
      .max(1024 * 1024)
      .optional(),
    agentsOff: z.array(z.string()).optional(),
    workspaces: z.unknown().optional()
  }),
  z.object({
    id: z.string(),
    name: z.string(),
    command: z.string(),
    args: z.array(z.string()),
    secrets: Ciphertexts.optional(),
    sealedTarget: z.string().optional(),
    agentsOff: z.array(z.string()).optional(),
    workspaces: z.unknown().optional()
  })
])

/**
 * One server as the file keeps it. `secrets` keys are header or env names; values are ciphertext.
 * With `sealedTarget`, `url` or `args` is a redacted copy for display and the real one is that
 * ciphertext, because it carried a key or token.
 */
export type StoredMcpServer = (
  | { id: string; name: string; url: string; sealedOAuth?: string }
  | { id: string; name: string; command: string; args: string[] }
) & {
  secrets: Record<string, string>
  sealedTarget?: string
  agentsOff: string[]
  workspaces: McpServerWorkspaces
}

export type McpHostListFile = {
  version: 1
  servers: StoredMcpServer[]
  /** Agents that get none of the host's servers, whatever each server's own switches say. */
  agentsOff: string[]
  /** An entry edited outside Quirky had no usable id and got a fresh one on this read. */
  idsAssigned?: boolean
}

const validAgents = (agents: readonly unknown[]): string[] => [
  ...new Set(
    agents.filter(
      (agent): agent is string => typeof agent === 'string' && MCP_SERVER_AGENT_PATTERN.test(agent)
    )
  )
]

function normalized(
  raw: z.infer<typeof StoredEntrySchema>,
  seen: Set<string>
): StoredMcpServer & { assigned: boolean } {
  const kept = MCP_SERVER_ID_PATTERN.test(raw.id) && !seen.has(raw.id)
  const id = kept ? raw.id : randomUUID()
  seen.add(id)
  const shared = {
    id,
    assigned: !kept,
    name: raw.name,
    secrets: raw.secrets ?? {},
    ...(raw.sealedTarget ? { sealedTarget: raw.sealedTarget } : {}),
    agentsOff: validAgents(raw.agentsOff ?? []),
    // An entry whose workspaces can't be read is on nowhere, never everywhere.
    workspaces:
      raw.workspaces === undefined
        ? ALL_MCP_SERVER_WORKSPACES
        : (McpServerWorkspacesSchema.safeParse(raw.workspaces).data ?? NO_WORKSPACES)
  }
  return 'url' in raw
    ? { ...shared, url: raw.url, ...(raw.sealedOAuth ? { sealedOAuth: raw.sealedOAuth } : {}) }
    : { ...shared, command: raw.command, args: raw.args }
}

function parseFile(text: string): McpHostListFile {
  const parsed: unknown = JSON.parse(text)
  const root = typeof parsed === 'object' && parsed !== null ? parsed : {}
  const servers = 'servers' in root ? root.servers : []
  const agentsOff = 'agentsOff' in root && Array.isArray(root.agentsOff) ? root.agentsOff : []
  const seen = new Set<string>()
  let idsAssigned = false
  const read = (Array.isArray(servers) ? servers : []).flatMap((entry) => {
    const one = StoredEntrySchema.safeParse(entry)
    if (!one.success) {
      return []
    }
    const { assigned, ...server } = normalized(one.data, seen)
    idsAssigned ||= assigned
    return [server]
  })
  return {
    version: 1,
    servers: read,
    agentsOff: validAgents(agentsOff),
    ...(idsAssigned ? { idsAssigned } : {})
  }
}

/** Bumped by every write this process makes, so callers can tell whether a call wrote the list. */
let epoch = 0

export function mcpHostListEpoch(): number {
  return epoch
}

export async function readMcpHostListFile(folder = mcpHostListFolder()): Promise<McpHostListFile> {
  try {
    return parseFile(await readFile(join(folder, FILE_NAME), 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, servers: [], agentsOff: [] }
    }
    throw error
  }
}

let queue: Promise<unknown> = Promise.resolve()

type McpHostListChange<T> = { servers: StoredMcpServer[]; agentsOff?: string[]; result: T }

/**
 * Applies `change` to the list under a cross-process lock and writes the result. A change that
 * returns the same arrays writes nothing. Changes within this process run one at a time.
 */
export function changeMcpHostList<T = void>(
  change: (
    servers: StoredMcpServer[],
    file: McpHostListFile
  ) => McpHostListChange<T> | Promise<McpHostListChange<T>>,
  folder = mcpHostListFolder()
): Promise<T> {
  const path = join(folder, FILE_NAME)
  const run = queue.then(() =>
    withFileTransactionLock(path, async () => {
      const before = await readMcpHostListFile(folder)
      const { servers, agentsOff = before.agentsOff, result } = await change(before.servers, before)
      if (servers !== before.servers || agentsOff !== before.agentsOff || before.idsAssigned) {
        const tmp = durableWriteTempPath(path)
        await writeFile(tmp, JSON.stringify({ version: 1, servers, agentsOff }, null, 2), {
          mode: 0o600
        })
        await renameDurable(tmp, path)
        epoch += 1
      }
      return result
    })
  )
  queue = run.catch(() => {})
  return run
}
