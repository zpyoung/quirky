export const AGENT_CLI_UPDATE_RUNTIME_CAPABILITY = 'agent-cli-update.v1' as const

export const AGENT_CLI_UPDATE_AGENTS = [
  'claude',
  'codex',
  'grok',
  'opencode',
  'opencode2',
  'omp',
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'qwen-code',
  'devin',
  'codebuddy',
  'antigravity',
  'dsh'
] as const

export type AgentCliUpdateAgent = (typeof AGENT_CLI_UPDATE_AGENTS)[number]

export type AgentCliUpdate = {
  agent: AgentCliUpdateAgent
  installedVersion: string
  latestVersion: string
  action:
    | { kind: 'update' }
    | { kind: 'command'; command: string }
    | { kind: 'instructions'; url: string }
}

export type AgentCliUpdateCheckResult = {
  updates: AgentCliUpdate[]
  updating: AgentCliUpdateAgent | null
}

export type AgentCliUpdateRunResult =
  | { ok: true }
  | {
      ok: false
      reason: 'busy' | 'not_available' | 'timed_out' | 'unverified' | 'failed'
      output?: string
    }

export const AGENT_CLI_UPDATE_MAX_MS = 10 * 60_000
