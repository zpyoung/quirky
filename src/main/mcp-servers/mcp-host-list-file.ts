// The host's MCP server list on disk: one 0600 JSON file under the user data folder. Saved header
// and env values sit in it only as SecretStore ciphertext, so the file never holds one in the clear.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment } from '../../shared/app-environment'
import {
  ALL_MCP_SERVER_WORKSPACES,
  MCP_SERVER_AGENT_PATTERN,
  MCP_SERVER_ID_PATTERN,
  mcpServerInputError,
  McpServerWorkspacesSchema,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import { mcpServerInputOf } from '../../shared/mcp-servers/mcp-server-config'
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
    id: z.string().optional(),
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
    id: z.string().optional(),
    name: z.string(),
    command: z.string(),
    args: z.array(z.string()).default([]),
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
  /** Entries this build can't read, as the file has them. Every write keeps them. */
  unreadable?: unknown[]
}

const validAgents = (agents: readonly unknown[]): string[] => [
  ...new Set(
    agents.filter(
      (agent): agent is string => typeof agent === 'string' && MCP_SERVER_AGENT_PATTERN.test(agent)
    )
  )
]

/**
 * An entry with no id is written back at once, so it's read only when that loses none of its fields
 * and Settings would accept it.
 */
function isReadable(raw: z.infer<typeof StoredEntrySchema>, entry: unknown): boolean {
  return (
    raw.id !== undefined ||
    (Object.keys(Object(entry)).every((key) => key in raw) &&
      mcpServerInputError(mcpServerInputOf(raw)) === null)
  )
}

function normalized(
  raw: z.infer<typeof StoredEntrySchema>,
  seen: Set<string>,
  freshId: () => string
): StoredMcpServer & { assigned: boolean } {
  const kept =
    raw.id !== undefined && MCP_SERVER_ID_PATTERN.test(raw.id) && !seen.has(raw.id)
      ? raw.id
      : undefined
  const id = kept ?? freshId()
  seen.add(id)
  const shared = {
    id,
    assigned: kept === undefined,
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
  const unreadable: unknown[] = []
  let idsAssigned = false
  const read = (Array.isArray(servers) ? servers : []).flatMap((entry, index) => {
    const one = StoredEntrySchema.safeParse(entry)
    if (!one.success || !isReadable(one.data, entry)) {
      unreadable.push(entry)
      return []
    }
    const { assigned, ...server } = normalized(one.data, seen, () =>
      // Derived, not random: launches read the list before any write saves the id.
      createHash('sha256').update(`${index}:${text}`).digest('hex').slice(0, 32)
    )
    idsAssigned ||= assigned
    return [server]
  })
  return {
    version: 1,
    servers: read,
    agentsOff: validAgents(agentsOff),
    ...(idsAssigned ? { idsAssigned } : {}),
    ...(unreadable.length > 0 ? { unreadable } : {})
  }
}

const warned = new Set<string>()

/** Logs once per distinct message, and never an entry itself: it can hold a key or token. */
function warnUnreadable(count: number, path: string): void {
  const message = `[mcp-servers] Skipping ${count} unreadable server(s) in ${path}; they may need a newer version of Quirky and are kept on disk.`
  if (!warned.has(message)) {
    warned.add(message)
    console.warn(message)
  }
}

/** Bumped by every write this process makes, so callers can tell whether a call wrote the list. */
let epoch = 0

export function mcpHostListEpoch(): number {
  return epoch
}

export async function readMcpHostListFile(folder = mcpHostListFolder()): Promise<McpHostListFile> {
  const path = join(folder, FILE_NAME)
  try {
    const file = parseFile(await readFile(path, 'utf8'))
    if (file.unreadable) {
      warnUnreadable(file.unreadable.length, path)
    }
    return file
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, servers: [], agentsOff: [] }
    }
    throw error
  }
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Applies `change` to the list under a cross-process lock and writes the result. A change that
 * returns the same arrays writes nothing. Changes within this process run one at a time.
 */
export function changeMcpHostList<T = void>(
  change: (
    servers: StoredMcpServer[],
    file: McpHostListFile
  ) => { servers: StoredMcpServer[]; agentsOff?: string[]; result: T },
  folder = mcpHostListFolder()
): Promise<T> {
  const path = join(folder, FILE_NAME)
  const run = queue.then(() =>
    withFileTransactionLock(path, async () => {
      const before = await readMcpHostListFile(folder)
      const { servers, agentsOff = before.agentsOff, result } = change(before.servers, before)
      if (servers !== before.servers || agentsOff !== before.agentsOff || before.idsAssigned) {
        const tmp = durableWriteTempPath(path)
        const entries = [...servers, ...(before.unreadable ?? [])]
        await writeFile(tmp, JSON.stringify({ version: 1, servers: entries, agentsOff }, null, 2), {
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
