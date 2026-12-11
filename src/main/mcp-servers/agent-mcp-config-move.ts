import { link, lstat, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import { syncDirectoryDurablySync, writeTempFileDurable } from '../durable-file-write'
import { runSerializedLocalFileWrite } from '../ipc/filesystem/local-disk-write-precondition'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../ipc/filesystem/local-regular-file-read'
import {
  agentMcpConfigKey,
  MAX_AGENT_MCP_CONFIG_BYTES,
  parseAgentMcpConfig,
  readAgentMcpServers,
  type AgentMcpConfigFile
} from './agent-mcp-config-read'
import { removeJsonMcpServer, removeTomlMcpServer } from './agent-mcp-config-remove'
import { addMcpServers } from './mcp-host-list'

const unsupported = () =>
  new McpServersError(
    'mcp_server_invalid',
    'This agent config cannot be edited without risking other settings. Copy the server instead.'
  )
const stale = () =>
  new McpServersError(
    'mcp_server_stale',
    'The agent config changed. Refresh the list before moving this server.'
  )

type MoveFile = { path: string; before: Buffer; after: string; mode: number }

async function readConfigBytes(path: string): Promise<{ bytes: Buffer; mode: number }> {
  const lexical = await lstat(path)
  if (!lexical.isFile() || lexical.nlink !== 1) {
    throw unsupported()
  }
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    if (stats.dev !== lexical.dev || stats.ino !== lexical.ino || stats.nlink !== 1) {
      throw stale()
    }
    return {
      bytes: await readLocalFileBounded(handle, MAX_AGENT_MCP_CONFIG_BYTES, stats.size),
      mode: stats.mode & 0o777
    }
  } finally {
    await handle.close()
  }
}

async function prepareFile(
  { file, names }: { file: AgentMcpConfigFile; names: Set<string> },
  key: string
): Promise<MoveFile> {
  const { bytes, mode } = await readConfigBytes(file.path)
  const before = bytes.toString('utf8')
  if (!Buffer.from(before).equals(bytes)) {
    throw unsupported()
  }
  let after = before
  for (const name of names) {
    const active = parseAgentMcpConfig(file, after).find(({ configName }) => configName === name)
    if (!active || agentMcpConfigKey(active.server) !== key) {
      throw stale()
    }
    const edited =
      file.dialect === 'mcp-json'
        ? removeJsonMcpServer(after, file.serversPath, name)
        : removeTomlMcpServer(after, name)
    if (edited === null) {
      throw unsupported()
    }
    after = edited
  }
  return { path: file.path, before: bytes, after, mode }
}

async function replaceConfig(file: MoveFile): Promise<boolean> {
  return runSerializedLocalFileWrite(
    file.path,
    async () => {
      const parent = dirname(file.path)
      const recovery = await mkdtemp(join(parent, '.quirky-mcp-move-'))
      let published = false
      const backup = join(recovery, basename(file.path))
      const replacement = join(recovery, 'replacement')
      let backupNeeded = false
      try {
        await writeTempFileDurable(replacement, file.after, file.mode)
        // Detach the actual destination so the compare examines the version a rename would replace.
        await rename(file.path, backup)
        backupNeeded = true
        syncDirectoryDurablySync(recovery)
        syncDirectoryDurablySync(parent)
        const current = await readConfigBytes(backup)
        if (current.mode !== file.mode || !current.bytes.equals(file.before)) {
          return false
        }
        // A concurrent save at the original name wins; link never clobbers it.
        await link(replacement, file.path)
        published = true
        syncDirectoryDurablySync(parent)
        return true
      } catch {
        return false
      } finally {
        if (backupNeeded && !published) {
          try {
            await link(backup, file.path)
            syncDirectoryDurablySync(parent)
            await rm(backup)
            backupNeeded = false
          } catch {
            // The original pathname is now occupied. Keep its predecessor in the private backup.
          }
        }
        await rm(replacement, { force: true }).catch(() => undefined)
        if (!backupNeeded) {
          await rmdir(recovery).catch(() => undefined)
        }
      }
    },
    () => false
  )
}

export async function moveAgentMcpServer(key: string) {
  const found = (await readAgentMcpServers()).get(key)
  if (!found) {
    throw stale()
  }
  const byPath = new Map<string, { file: AgentMcpConfigFile; names: Set<string> }>()
  for (const { file, configName } of found.locations) {
    const group = byPath.get(file.path) ?? { file, names: new Set<string>() }
    group.names.add(configName)
    byPath.set(file.path, group)
  }
  const files = await Promise.all([...byPath.values()].map((source) => prepareFile(source, key)))
  const [server] = await addMcpServers([found.server], { nameGiven: false })
  let failedSources = 0
  for (const file of files) {
    if (!(await replaceConfig(file).catch(() => false))) {
      failedSources++
    }
  }
  return { server: server!, failedSources }
}
