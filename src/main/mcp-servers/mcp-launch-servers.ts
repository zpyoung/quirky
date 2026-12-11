import { createHash } from 'node:crypto'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { mcpServerWorkspaceKeyOf } from '../../shared/mcp-servers/mcp-servers'
import { prependQuirkyCliDirToChildPath } from '../cli/quirky-cli-child-path'
import {
  agentOwnMcpServerNames,
  claudeHasManagedMcpConfig,
  isMcpConfigAgent,
  readMcpTerminalConfigNames
} from './agent-mcp-config-read'
import { mcpServersForLaunch, type McpLaunchServer } from './mcp-host-list'
import { readMcpHostListFile, type McpHostListFile } from './mcp-host-list-file'
import type { McpTerminalDelivery } from './mcp-terminal-delivery-record'

export type DeliveredMcpServer =
  | { name: string; url: string }
  | { name: string; command: string; args: string[]; env?: Record<string, string> }

type Launch = {
  agent: string
  worktreeId: string | null
  env?: NodeJS.ProcessEnv
  cwd?: string
  stdioOnly?: boolean
}

type TerminalObservation = {
  agent: McpTerminalDelivery['agent']
  configPath: string
  report: (fingerprint: string) => void
  snapshot?: McpHostListFile
}

export async function currentMcpTerminalFingerprint(
  delivery: McpTerminalDelivery,
  snapshot: McpHostListFile
): Promise<string | null> {
  if (delivery.agent === 'claude' && (await claudeHasManagedMcpConfig())) {
    return null
  }
  let fingerprint: string | null = null
  await readDeliveredMcpServers(
    { agent: delivery.agent, worktreeId: delivery.workspaceId },
    {
      agent: delivery.agent,
      configPath: delivery.configPath,
      report: (value) => {
        fingerprint = value
      },
      snapshot
    }
  )
  return fingerprint
}

function needsBridge(server: McpLaunchServer, launch: Launch): boolean {
  return server.hasSecrets || (launch.stdioOnly === true && 'url' in server)
}

export function quirkyMcpBridgeLauncher(): { launcher: string; userDataPath: string } | null {
  if (!hasAppEnvironment()) {
    return null
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const launcher = prependQuirkyCliDirToChildPath(
    {},
    { isPackaged: app.isPackaged(), userDataPath, resourcesPath: process.resourcesPath ?? null }
  )
  return launcher ? { launcher, userDataPath } : null
}

/** Delivery never opens secret values. The stdio bridge rechecks scope and decrypts on this host. */
export async function readDeliveredMcpServers(
  launch: Launch,
  terminal?: TerminalObservation
): Promise<DeliveredMcpServer[]> {
  if (!hasAppEnvironment()) {
    return []
  }
  const { agent, worktreeId, env } = launch
  const workspaceKey = worktreeId ? mcpServerWorkspaceKeyOf(worktreeId) : null
  const listed = mcpServersForLaunch(
    agent,
    workspaceKey,
    terminal?.snapshot ?? (await readMcpHostListFile()),
    !!terminal
  )
  if (listed.length === 0) {
    terminal?.report(createHash('sha256').digest('hex'))
    return []
  }
  const own = terminal
    ? await readMcpTerminalConfigNames(terminal.agent, terminal.configPath)
    : isMcpConfigAgent(agent)
      ? await agentOwnMcpServerNames(agent, env, env?.HOME, launch.cwd)
      : null
  const cli = listed.some((server) => needsBridge(server, launch))
    ? quirkyMcpBridgeLauncher()
    : null
  const servers: DeliveredMcpServer[] = []
  const hash = terminal ? createHash('sha256') : null
  for (const server of listed) {
    if (own?.has(server.name)) {
      continue
    }
    const prior = servers.length
    if (!needsBridge(server, launch)) {
      servers.push(
        'url' in server
          ? { name: server.name, url: server.url }
          : { name: server.name, command: server.command, args: server.args }
      )
    } else if (cli) {
      servers.push({
        name: server.name,
        command: cli.launcher,
        args: [
          'mcp',
          'connect',
          server.id,
          '--agent',
          agent,
          ...(worktreeId ? ['--workspace', worktreeId] : ['--outside-workspace'])
        ],
        // Agents can trim inherited environment variables before spawning an MCP child.
        env: { QUIRKY_USER_DATA_PATH: cli.userDataPath }
      })
    }
    if (hash && servers.length > prior) {
      const last = servers[prior]
      if (terminal?.agent !== 'codex' || codexOverrides(last)) {
        hash.update(JSON.stringify([server.id, server.version]))
      }
    }
  }
  if (hash) {
    terminal?.report(hash.digest('hex'))
  }
  return servers
}

export function claudeMcpServers(servers: readonly DeliveredMcpServer[]) {
  return Object.fromEntries(
    servers.map((server) => [
      server.name,
      'url' in server
        ? { type: 'http' as const, url: server.url }
        : {
            type: 'stdio' as const,
            command: server.command,
            args: server.args,
            ...(server.env ? { env: server.env } : {})
          }
    ])
  )
}

const TOML_BARE_KEY = /^[A-Za-z0-9_-]+$/

function tomlLiteral(value: string): string | null {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f || code === 0x27) {
      return null
    }
  }
  return `'${value}'`
}

function codexOverrides(server: DeliveredMcpServer): string[] | null {
  const key = `mcp_servers.${server.name}`
  if ('url' in server) {
    const url = tomlLiteral(server.url)
    return url ? [`${key}.url=${url}`] : null
  }
  const command = tomlLiteral(server.command)
  const args = server.args.map(tomlLiteral)
  const env = Object.entries(server.env ?? {}).map(([name, value]) => ({
    name,
    value: tomlLiteral(value)
  }))
  if (
    !command ||
    args.some((arg) => arg === null) ||
    env.some(({ name, value }) => value === null || !TOML_BARE_KEY.test(name))
  ) {
    return null
  }
  return [
    `${key}.command=${command}`,
    `${key}.args=[${args.join(',')}]`,
    ...(env.length > 0
      ? [`${key}.env={${env.map(({ name, value }) => `${name}=${value}`).join(',')}}`]
      : [])
  ]
}

export function codexMcpConfigArgs(servers: readonly DeliveredMcpServer[]): string[] {
  const args: string[] = []
  for (const server of servers) {
    const overrides = codexOverrides(server)
    if (!overrides) {
      console.warn(`[mcp-servers] ${server.name} can’t be passed to Codex`)
      continue
    }
    for (const override of overrides) {
      args.push('-c', override)
    }
  }
  return args
}
