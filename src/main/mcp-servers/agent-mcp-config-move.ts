import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import {
  replaceRegularFilePreservingEdits,
  snapshotSingleLinkFile,
  type RegularFileSnapshot
} from '../ipc/filesystem/replace-regular-file-preserving-edits'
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

type MoveFile = { path: string; before: RegularFileSnapshot; after: string }

async function prepareFile(
  { file, names }: { file: AgentMcpConfigFile; names: Set<string> },
  key: string
): Promise<MoveFile> {
  let snapshot: RegularFileSnapshot
  try {
    snapshot = await snapshotSingleLinkFile(file.path, MAX_AGENT_MCP_CONFIG_BYTES)
  } catch {
    throw unsupported()
  }
  const before = snapshot.bytes.toString('utf8')
  if (!Buffer.from(before).equals(snapshot.bytes)) {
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
  return { path: file.path, before: snapshot, after }
}

async function replaceConfig(file: MoveFile): Promise<boolean> {
  return (
    await replaceRegularFilePreservingEdits({
      path: file.path,
      expected: file.before,
      contents: file.after,
      maximumBytes: MAX_AGENT_MCP_CONFIG_BYTES,
      recoveryPrefix: '.quirky-mcp-move-'
    })
  ).published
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
