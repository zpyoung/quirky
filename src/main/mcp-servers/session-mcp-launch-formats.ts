import { runProcess } from '@quirky/process-host'
import { compareAppVersions, parseCliVersion } from '../../shared/app-version'
import { resolveCommandOnLocalPath } from '../ipc/command-path-resolver'
import type { DeliveredMcpServer } from './mcp-launch-servers'

export type SessionMcpFileAgent = 'copilot' | 'amp' | 'pi'

export async function probeMcpFileAgent(
  agent: SessionMcpFileAgent,
  executable: string,
  env: NodeJS.ProcessEnv,
  cwd?: string
): Promise<string | null> {
  const program = await resolveCommandOnLocalPath(executable, { env, cwd })
  if (!program) {
    return null
  }
  const probe = async (argument: '--help' | '--version') => {
    const result = await runProcess({
      program,
      args: [argument],
      env,
      cwd,
      timeoutMs: 2_000,
      maxOutputBytes: 128 * 1024,
      killOnOutputLimit: true
    })
    return result.code === 0 && !result.timedOut && !result.outputTruncated
      ? `${result.stdout}\n${result.stderr}`
      : ''
  }
  if (agent === 'pi') {
    const [help, version] = await Promise.all([probe('--help'), probe('--version')])
    const semver = parseCliVersion(version)
    return semver &&
      compareAppVersions(semver, '0.99.0') >= 0 &&
      /(?:^|\s)--extension(?:[\s,=]|$)/.test(help)
      ? program
      : null
  }
  const help = await probe('--help')
  return (agent === 'copilot'
    ? /(?:^|\s)--additional-mcp-config(?:[\s,=]|$)/
    : /(?:^|\s)--mcp-config(?:[\s,=]|$)/
  ).test(help)
    ? program
    : null
}

export function sessionMcpLaunchFile(
  agent: SessionMcpFileAgent,
  servers: readonly DeliveredMcpServer[]
): { content: string; extension: string; args: (path: string) => string[] } {
  if (agent === 'copilot') {
    const mcpServers = Object.fromEntries(
      servers.map((server) => [
        server.name,
        'url' in server
          ? { type: 'http', url: server.url, tools: ['*'] }
          : {
              type: 'local',
              command: server.command,
              args: server.args,
              env: server.env,
              tools: ['*']
            }
      ])
    )
    return {
      content: JSON.stringify({ mcpServers }),
      extension: 'json',
      args: (path) => ['--additional-mcp-config', `@${path}`]
    }
  }
  const entries = Object.fromEntries(
    servers.map((server) => [
      server.name,
      'url' in server
        ? { url: server.url }
        : { command: server.command, args: server.args, env: server.env }
    ])
  )
  if (agent === 'amp') {
    return {
      content: JSON.stringify(entries),
      extension: 'json',
      args: (path) => ['--mcp-config', path]
    }
  }
  const source = `export default function activate(pi) {
  if (typeof pi.registerMcpServer !== 'function') return;
  for (const [name, server] of ${JSON.stringify(Object.entries(entries))}) {
    try { pi.registerMcpServer(name, server); }
    catch { console.warn('Quirky could not register an MCP server.'); }
  }
}\n`
  return { content: source, extension: 'js', args: (path) => ['--extension', path] }
}
