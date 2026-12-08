import { getAgentSessionOptionCatalog } from '../agent-session-option-catalog'
import type { GlobalSettings } from '../global-settings-types'
import type { TuiAgent } from '../tui-agent'
import type { ModelFamily, TierCandidate } from './workstream-pipeline-types'

const SINGLE_PROVIDER_HARNESS_FAMILY: Partial<Record<string, ModelFamily>> = {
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
  if (model && model.trim().length > 0) {
    return familyFromModelString(model)
  }

  if (defaultModel && defaultModel.trim().length > 0) {
    const fromDefault = familyFromModelString(defaultModel)
    if (fromDefault !== 'unknown') {
      return fromDefault
    }
  }

  const catalog = getAgentSessionOptionCatalog(agent)
  const catalogDefault = catalog?.models.find((entry) => entry.isDefault)
  if (catalogDefault) {
    const fromCatalog = familyFromModelString(catalogDefault.id)
    if (fromCatalog !== 'unknown') {
      return fromCatalog
    }
  }

  return SINGLE_PROVIDER_HARNESS_FAMILY[agent] ?? 'unknown'
}

export const BUILT_IN_TIER_DEFAULTS: {
  cheap: readonly TierCandidate[]
  strong: readonly TierCandidate[]
} = {
  cheap: [
    { agent: 'claude', model: 'haiku' },
    { agent: 'gemini', model: 'gemini-2.5-flash' },
    { agent: 'codex', model: 'gpt-5.5' },
    { agent: 'grok', model: 'grok-4.5' }
  ],
  strong: [
    { agent: 'claude', model: 'opus', effort: 'high' },
    { agent: 'codex', model: 'gpt-5.6-sol', effort: 'high' },
    { agent: 'gemini', model: 'gemini-2.5-pro' },
    { agent: 'grok', model: 'grok-4.7' }
  ]
}

export function resolveTierCandidates(
  tier: 'cheap' | 'strong',
  enabledAgents: readonly TuiAgent[],
  overrides?: GlobalSettings['pipelineTierOverrides']
): TierCandidate[] {
  const enabledSet = new Set<string>(enabledAgents)
  const candidates = overrides?.[tier] ?? BUILT_IN_TIER_DEFAULTS[tier]
  return candidates.filter((candidate) => enabledSet.has(candidate.agent))
}
