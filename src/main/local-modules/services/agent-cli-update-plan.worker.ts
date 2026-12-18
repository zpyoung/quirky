type Input = {
  agent: string
  installedVersion: string
  homebrew: { keg: string; cask: boolean } | null
}

type Output =
  | { kind: 'update'; args: string[] }
  | { kind: 'command'; command: string }
  | { kind: 'instructions'; url: string }

const INSTRUCTIONS: Record<string, string> = {
  codex: 'https://developers.openai.com/codex/cli/',
  kimi: 'https://moonshotai.github.io/kimi-code/',
  hermes: 'https://hermes-agent.nousresearch.com/docs/',
  aug: 'https://docs.augmentcode.com/cli/setup-auggie/install-auggie',
  'qwen-code': 'https://qwenlm.github.io/qwen-code-docs/',
  devin: 'https://devin.ai/cli',
  dsh: 'https://deepseek-harness.github.io/deepseek-harness/'
}

const UPDATE = ['claude', 'grok', 'omp', 'copilot', 'cursor', 'goose', 'codebuddy', 'antigravity']
const UPGRADE = ['opencode', 'opencode2', 'kilo', 'mimo-code']
const INSTRUCTIONS_ONLY = ['hermes', 'aug', 'devin', 'dsh']
// the first version of each agent whose updater can run unattended
const UPDATE_SINCE: Record<string, string> = {
  codex: '0.126.0',
  kimi: '2.0.0',
  'qwen-code': '0.20.0'
}

function parse(value: string): { core: number[]; prerelease: string[] } | null {
  const match = value
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+([0-9A-Za-z-.]+))?$/)
  return match
    ? {
        core: [Number(match[1]), Number(match[2]), Number(match[3])],
        prerelease: match[4]?.split('.') ?? []
      }
    : null
}

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)
  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1
  }
  return leftNumeric ? Number(left) - Number(right) : left.localeCompare(right)
}

// unparseable versions compare equal, so they count as reaching the target
function reaches(version: string, target: string): boolean {
  const left = parse(version)
  const right = parse(target)
  if (!left || !right) {
    return true
  }
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) {
      return left.core[index] > right.core[index]
    }
  }
  if (left.prerelease.length === 0) {
    return true
  }
  if (right.prerelease.length === 0) {
    return false
  }
  const shared = Math.min(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < shared; index += 1) {
    const comparison = compareIdentifiers(left.prerelease[index], right.prerelease[index])
    if (comparison !== 0) {
      return comparison > 0
    }
  }
  return left.prerelease.length >= right.prerelease.length
}

/** Standalone twin of the agent CLI update planning; a worker cannot import it. */
export function run(input: Input): Output {
  if (input.homebrew) {
    return {
      kind: 'command',
      command: `brew upgrade ${input.homebrew.cask ? '--cask ' : ''}${input.homebrew.keg}`
    }
  }
  const { agent } = input
  if (UPDATE.includes(agent)) {
    return { kind: 'update', args: ['update'] }
  }
  if (UPGRADE.includes(agent)) {
    return { kind: 'update', args: ['upgrade'] }
  }
  if (INSTRUCTIONS_ONLY.includes(agent)) {
    return { kind: 'instructions', url: INSTRUCTIONS[agent] }
  }
  const since = UPDATE_SINCE[agent]
  if (since !== undefined && reaches(input.installedVersion, since)) {
    return { kind: 'update', args: agent === 'kimi' ? ['update', '--yes'] : ['update'] }
  }
  return { kind: 'instructions', url: INSTRUCTIONS[agent] }
}
