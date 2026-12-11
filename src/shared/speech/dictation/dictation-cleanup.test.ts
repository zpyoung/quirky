import { describe, expect, it } from 'vitest'
import { normalizeSourceControlAiSettings } from '../../source-control-ai-settings'
import type { SourceControlActionRecipe } from '../../source-control-ai-actions'
import { isDictationCleanupOn, resolveDictationCleanupTarget } from './dictation-cleanup'

function settingsWith(dictationCleanup?: SourceControlActionRecipe) {
  return {
    defaultTuiAgent: 'claude' as const,
    sourceControlAi: {
      ...normalizeSourceControlAiSettings(undefined),
      agentId: 'custom' as const,
      customAgentCommand: 'ollama run llama3.1 {prompt}',
      ...(dictationCleanup ? { actions: { dictationCleanup } } : {})
    }
  }
}

describe('AI cleanup consent', () => {
  it("keeps the user's existing consent for a supported stock agent", () => {
    const settings = settingsWith({ agentId: null })
    expect(resolveDictationCleanupTarget(settings)).toBe('claude')
    expect(
      isDictationCleanupOn({
        ...settings,
        voice: { aiCleanup: true, aiCleanupConsentAgent: 'claude' }
      })
    ).toBe(true)
    expect(
      isDictationCleanupOn({
        ...settings,
        voice: { aiCleanup: true, aiCleanupConsentAgent: 'omp' }
      })
    ).toBe(false)
  })

  it.each(['codex', 'custom'] as const)('leaves dictation untouched with %s', (agentId) => {
    const settings = settingsWith({ agentId })
    expect(
      isDictationCleanupOn({
        ...settings,
        voice: { aiCleanup: true, aiCleanupConsentAgent: agentId }
      })
    ).toBe(false)
  })

  it('does not allow a command override or recipe arguments, even with consent for the stock agent', () => {
    const voice = { aiCleanup: true, aiCleanupConsentAgent: 'claude' }
    expect(
      isDictationCleanupOn({
        ...settingsWith({ agentId: 'claude' }),
        agentCmdOverrides: { claude: '/opt/bin/claude' },
        voice
      })
    ).toBe(false)
    expect(
      isDictationCleanupOn({
        ...settingsWith({ agentId: 'claude', agentArgs: '--verbose' }),
        voice
      })
    ).toBe(false)
  })
})
