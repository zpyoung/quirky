import type { ModelFamily } from './pipeline-schema'

export type TierCandidate = {
  agent: string
  model?: string
  effort?: string
}

export type TierOverrides = {
  cheap?: TierCandidate[]
  strong?: TierCandidate[]
}

const SINGLE_PROVIDER_HARNESS_FAMILY: Record<string, ModelFamily> = {
  claude: 'claude',
  'claude-agent-teams': 'claude',
  openclaude: 'claude',
  codex: 'openai',
  gemini: 'gemini',
  grok: 'grok',
  kimi: 'kimi',
  'mistral-vibe': 'mistral',
  'qwen-code': 'qwen',
  dsh: 'deepseek'
}

export function familyFromModelString(model: string): ModelFamily {
  const trimmed = model.trim().toLowerCase()
  if (!trimmed) {
    return 'unknown'
  }
  const slashIndex = trimmed.lastIndexOf('/')
  const tail = slashIndex === -1 ? trimmed : trimmed.slice(slashIndex + 1)

  if (
    /^(?:claude(?:$|[-_.])|opus(?:$|[-_.])|sonnet(?:$|[-_.])|haiku(?:$|[-_.])|fable(?:$|[-_.]))/.test(
      tail
    )
  ) {
    return 'claude'
  }
  if (/^(?:gpt-|o1(?:$|[-_.])|o3(?:$|[-_.])|o4(?:$|[-_.])|codex)/.test(tail)) {
    return 'openai'
  }
  if (/^gemini(?:$|[-_.])/.test(tail)) {
    return 'gemini'
  }
  if (/^grok(?:$|[-_.])/.test(tail)) {
    return 'grok'
  }
  if (/^deepseek(?:$|[-_.])/.test(tail)) {
    return 'deepseek'
  }
  if (tail.startsWith('qwen')) {
    return 'qwen'
  }
  if (tail.startsWith('mistral')) {
    return 'mistral'
  }
  if (tail.startsWith('kimi')) {
    return 'kimi'
  }
  return 'unknown'
}

export function resolveModelFamily(
  agent: string,
  model?: string | null,
  defaultModel?: string | null
): ModelFamily {
  if (model) {
    const parsed = familyFromModelString(model)
    if (parsed !== 'unknown') {
      return parsed
    }
  }
  if (defaultModel) {
    const parsed = familyFromModelString(defaultModel)
    if (parsed !== 'unknown') {
      return parsed
    }
  }
  return Object.hasOwn(SINGLE_PROVIDER_HARNESS_FAMILY, agent)
    ? SINGLE_PROVIDER_HARNESS_FAMILY[agent]!
    : 'unknown'
}

export const BUILT_IN_TIER_DEFAULTS: {
  cheap: TierCandidate[]
  strong: TierCandidate[]
} = {
  cheap: [
    { agent: 'claude', model: 'haiku' },
    { agent: 'codex', model: 'gpt-5.4-mini' },
    { agent: 'gemini', model: 'gemini-2.5-flash' }
  ],
  strong: [
    { agent: 'claude', model: 'opus' },
    { agent: 'codex', model: 'gpt-5.4' },
    { agent: 'gemini', model: 'gemini-2.5-pro' }
  ]
}

export function resolveTierCandidates(
  tier: 'cheap' | 'strong',
  enabledAgents: readonly string[],
  overrides?: TierOverrides
): TierCandidate[] {
  const configured = overrides?.[tier]?.length ? overrides[tier]! : BUILT_IN_TIER_DEFAULTS[tier]
  const enabled = new Set(enabledAgents)
  return configured.filter((candidate) => enabled.has(candidate.agent))
}
