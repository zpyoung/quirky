import { runProcess } from '@quirky/process-host'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { stat } from 'node:fs/promises'
import {
  MCP_AGENT_CONFIG_DELIVERY,
  type McpAgentConfigDeliveryAgent
} from '../../shared/mcp-servers/mcp-servers'
import { resolveCommandOnLocalPath } from '../ipc/command-path-resolver'

const EXECUTABLES: Record<McpAgentConfigDeliveryAgent, readonly string[]> = {
  cursor: ['cursor-agent', 'agent'],
  droid: ['droid'],
  grok: ['grok'],
  antigravity: ['agy']
}

export function isMcpAgentConfigDeliveryAgent(
  agent: string | undefined
): agent is McpAgentConfigDeliveryAgent {
  return MCP_AGENT_CONFIG_DELIVERY.some((entry) => entry === agent)
}

function absoluteOverride(value: string | undefined, fallback: string): string {
  const normalized = value?.trim()
  return normalized && isAbsolute(normalized) ? resolve(normalized) : fallback
}

export function userMcpAgentConfigPath(
  agent: McpAgentConfigDeliveryAgent,
  env: NodeJS.ProcessEnv = process.env
): string {
  const home = absoluteOverride(env.HOME, homedir())
  switch (agent) {
    case 'cursor':
      return join(absoluteOverride(env.CURSOR_CONFIG_DIR, join(home, '.cursor')), 'mcp.json')
    case 'droid':
      return join(absoluteOverride(env.FACTORY_HOME_OVERRIDE, home), '.factory', 'mcp.json')
    case 'grok':
      return join(absoluteOverride(env.GROK_HOME, join(home, '.grok')), 'config.toml')
    case 'antigravity':
      return join(home, '.gemini', 'config', 'mcp_config.json')
  }
}

export function projectMcpAgentConfigPath(
  agent: McpAgentConfigDeliveryAgent,
  folder: string
): string {
  switch (agent) {
    case 'cursor':
      return join(folder, '.cursor', 'mcp.json')
    case 'droid':
      return join(folder, '.factory', 'mcp.json')
    case 'grok':
      return join(folder, '.grok', 'config.toml')
    case 'antigravity':
      return join(folder, '.agents', 'mcp_config.json')
  }
}

const probes = new Map<string, { signature: string; supported: boolean }>()

export async function probeMcpAgentConfigDelivery(
  agent: McpAgentConfigDeliveryAgent,
  input: {
    executable?: string
    env?: NodeJS.ProcessEnv
    cwd?: string
  } = {}
): Promise<string | null> {
  const env = input.env ?? process.env
  for (const executable of input.executable ? [input.executable] : EXECUTABLES[agent]) {
    if (!EXECUTABLES[agent].includes(basename(executable))) {
      continue
    }
    const program = await resolveCommandOnLocalPath(executable, { env, cwd: input.cwd })
    if (!program) {
      continue
    }
    const info = await stat(program).catch(() => null)
    if (!info) {
      continue
    }
    const signature = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`
    const key = `${agent}\0${program}`
    let cached = probes.get(key)
    if (cached?.signature !== signature) {
      const answer = await runProcess({
        program,
        args: ['mcp', '--help'],
        env,
        cwd: input.cwd,
        timeoutMs: 2_000,
        maxOutputBytes: 128 * 1024,
        killOnOutputLimit: true
      }).catch(() => null)
      const supported =
        answer?.code === 0 &&
        !answer.timedOut &&
        !answer.outputTruncated &&
        /^\s*(?:\$?\s*(?:\S+\s+)?mcp\s+)?list(?:\s|$)/m.test(`${answer.stdout}\n${answer.stderr}`)
      cached = { signature, supported }
      if (probes.size >= 64 && !probes.has(key)) {
        const first = probes.keys().next()
        if (!first.done) {
          probes.delete(first.value)
        }
      }
      probes.set(key, cached)
    }
    if (cached.supported) {
      return program
    }
  }
  return null
}
