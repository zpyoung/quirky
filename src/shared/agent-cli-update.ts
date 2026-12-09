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

export const AGENT_CLI_UPDATE_INSTRUCTIONS = {
  codex: 'https://developers.openai.com/codex/cli/',
  kimi: 'https://moonshotai.github.io/kimi-code/',
  hermes: 'https://hermes-agent.nousresearch.com/docs/',
  aug: 'https://docs.augmentcode.com/cli/setup-auggie/install-auggie',
  'qwen-code': 'https://qwenlm.github.io/qwen-code-docs/',
  devin: 'https://devin.ai/cli',
  dsh: 'https://deepseek-harness.github.io/deepseek-harness/'
} as const satisfies Partial<Record<AgentCliUpdateAgent, string>>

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
  | { ok: true; verification?: 'version_changed' }
  | {
      ok: false
      reason: 'busy' | 'not_available' | 'timed_out' | 'unverified' | 'failed'
      output?: string
    }

export const AGENT_CLI_UPDATE_MAX_MS = 10 * 60_000
