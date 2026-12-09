import { compareAppVersions, parseCliVersion } from '../../shared/app-version'
import { parseCodexCliVersion } from '../../shared/codex-cli-installation'
import type { AgentCliUpdateAgent } from '../../shared/agent-cli-update'

export type AgentCliUpdatePlan =
  | { kind: 'update'; args: readonly string[] }
  | { kind: 'command'; command: string }
  | { kind: 'instructions'; url: string }

export type AgentCliReleaseSource =
  | { kind: 'claude' }
  | { kind: 'codex' }
  | { kind: 'npm'; name: string; tag?: 'stable' | 'latest' }
  | { kind: 'github'; repo: string }
  | { kind: 'acp'; id: string }
  | { kind: 'agy' }

export const CODEX_UPDATE_SINCE = '0.126.0'
const KIMI_CODE_SINCE = '2.0.0'
const QWEN_UPDATE_SINCE = '0.20.0'

const update = { kind: 'update', args: ['update'] } as const
const upgrade = { kind: 'update', args: ['upgrade'] } as const
const instructions = (url: string): AgentCliUpdatePlan => ({ kind: 'instructions', url })
const npm = (name: string): AgentCliReleaseSource => ({ kind: 'npm', name })

type Definition = {
  command?: string
  parseVersion?: typeof parseCliVersion
  release: AgentCliReleaseSource | ((installed: string) => AgentCliReleaseSource)
  plan: AgentCliUpdatePlan | ((installed: string) => AgentCliUpdatePlan)
}

export const AGENT_CLI_UPDATE_DEFINITIONS: Record<AgentCliUpdateAgent, Definition> = {
  claude: { release: { kind: 'claude' }, plan: update },
  codex: {
    parseVersion: parseCodexCliVersion,
    release: { kind: 'codex' },
    plan: (version) =>
      compareAppVersions(version, CODEX_UPDATE_SINCE) >= 0
        ? update
        : instructions('https://developers.openai.com/codex/cli/')
  },
  grok: { release: npm('@xai-official/grok'), plan: update },
  opencode: {
    release: (version) =>
      npm(compareAppVersions(version, '2.0.0-0') < 0 ? 'opencode-ai' : '@opencode/cli'),
    plan: upgrade
  },
  opencode2: { release: npm('@opencode/cli'), plan: upgrade },
  omp: { release: npm('@oh-my-pi/pi-coding-agent'), plan: update },
  copilot: { release: npm('@github/copilot'), plan: update },
  kimi: {
    release: npm('@moonshot-ai/kimi-code'),
    plan: (version) =>
      compareAppVersions(version, KIMI_CODE_SINCE) >= 0
        ? { kind: 'update', args: ['update', '--yes'] }
        : instructions('https://moonshotai.github.io/kimi-code/')
  },
  cursor: {
    parseVersion: (output) => parseCliVersion(output)?.split('-')[0] ?? null,
    release: { kind: 'acp', id: 'cursor' },
    plan: update
  },
  hermes: {
    release: { kind: 'github', repo: 'NousResearch/hermes-agent' },
    // Its updater restarts the gateways that serve open chats.
    plan: { kind: 'command', command: 'hermes update' }
  },
  goose: { release: { kind: 'github', repo: 'aaif-goose/goose' }, plan: update },
  aug: {
    release: npm('@augmentcode/auggie'),
    plan: instructions('https://docs.augmentcode.com/cli/setup-auggie/install-auggie')
  },
  kilo: { release: npm('@kilocode/cli'), plan: upgrade },
  'mimo-code': { release: npm('@mimo-ai/cli'), plan: upgrade },
  'qwen-code': {
    release: npm('@qwen-code/qwen-code'),
    // Older Qwen treats the word "update" as an agent prompt.
    plan: (version) =>
      compareAppVersions(version, QWEN_UPDATE_SINCE) >= 0
        ? update
        : instructions('https://qwenlm.github.io/qwen-code-docs/')
  },
  devin: {
    release: { kind: 'acp', id: 'devin' },
    plan: { kind: 'command', command: 'devin update' }
  },
  codebuddy: { release: npm('@tencent-ai/codebuddy-code'), plan: update },
  antigravity: { command: 'agy', release: { kind: 'agy' }, plan: update },
  dsh: {
    command: 'dsh',
    release: npm('@deepseek-ai/dsh'),
    plan: instructions('https://deepseek-harness.github.io/deepseek-harness/')
  }
}

export function homebrewCliUpdate(realPath: string): { keg: string; cask: boolean } | null {
  const match = /\/(Cellar|Caskroom)\/([a-z0-9][a-z0-9@+_.-]*)\/[^/]+\//.exec(realPath)
  return match ? { keg: match[2], cask: match[1] === 'Caskroom' } : null
}
