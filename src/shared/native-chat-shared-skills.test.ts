import { describe, expect, it } from 'vitest'
import { getNativeChatAgentProfile } from './native-chat-agent-profiles'
import { nativeChatSkillEngineFor } from './native-chat-shared-skills'

describe('nativeChatSkillEngineFor', () => {
  it.each([
    'claude',
    'codex',
    'pi',
    'opencode',
    'opencode2',
    'grok',
    'omp',
    'antigravity'
  ] as const)('maps %s to itself', (agent) => {
    expect(nativeChatSkillEngineFor(agent)).toBe(agent)
  })

  it('maps every agent whose profile reads Claude-owned roots to claude', () => {
    for (const agent of ['claude', 'openclaude'] as const) {
      expect(getNativeChatAgentProfile(agent)?.skillSourceOwner).toBe('claude')
      expect(nativeChatSkillEngineFor(agent)).toBe('claude')
    }
  })

  it('sends an agent without skill rules to acp-other', () => {
    expect(nativeChatSkillEngineFor('brand-new-agent')).toBe('acp-other')
    expect(nativeChatSkillEngineFor('toString')).toBe('acp-other')
    expect(nativeChatSkillEngineFor('acp-other')).toBe('acp-other')
  })
})
