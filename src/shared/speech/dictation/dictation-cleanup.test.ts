import { describe, expect, it } from 'vitest'
import { normalizeSourceControlAiSettings } from '../../source-control-ai-settings'
import {
  dictationCleanupUsesCustomCommand,
  isDictationCleanupOn,
  resolveDictationCleanupTarget
} from './dictation-cleanup'

function settingsWith(
  dictationCleanup: { agentId?: 'claude' | 'custom' | null } | undefined,
  customAgentCommand = 'ollama run llama3.1 {prompt}'
) {
  return {
    defaultTuiAgent: 'claude' as const,
    sourceControlAi: {
      ...normalizeSourceControlAiSettings(undefined),
      agentId: 'custom' as const,
      customAgentCommand,
      ...(dictationCleanup ? { actions: { dictationCleanup } } : {})
    }
  }
}

describe('dictationCleanupUsesCustomCommand', () => {
  it('follows the global Custom command when cleanup has no agent of its own', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith(undefined))).toBe(true)
    expect(resolveDictationCleanupTarget(settingsWith(undefined))?.agentId).toBe('custom')
  })

  it('stays on Custom command while the command is still empty', () => {
    const settings = settingsWith({ agentId: 'custom' }, '')
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(true)
    expect(resolveDictationCleanupTarget(settings)).toBeNull()
  })

  it('treats an explicit default agent as not the Custom command, like the resolver', () => {
    const settings = settingsWith({ agentId: null })
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(false)
    expect(resolveDictationCleanupTarget(settings)?.agentId).toBe('claude')
  })

  it('is false when cleanup picks a TUI agent', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith({ agentId: 'claude' }))).toBe(false)
  })
})

describe('AI cleanup consent', () => {
  it('keeps consent for a stock agent but requires new consent for an overridden command', () => {
    const stock = settingsWith({ agentId: 'claude' })
    const stockConsent = { aiCleanup: true, aiCleanupConsentAgent: 'claude' }
    const override = { ...stock, agentCmdOverrides: { claude: '/opt/bin/claude' } }
    expect(isDictationCleanupOn({ ...stock, voice: stockConsent })).toBe(true)
    expect(isDictationCleanupOn({ ...override, voice: stockConsent })).toBe(false)

    const voice = {
      aiCleanup: true,
      aiCleanupConsentAgent: resolveDictationCleanupTarget(override)?.consentKey
    }
    expect(isDictationCleanupOn({ ...override, voice })).toBe(true)
    expect(isDictationCleanupOn({ ...stock, voice })).toBe(false)
    expect(
      isDictationCleanupOn({
        ...override,
        agentCmdOverrides: { claude: '/opt/bin/other-claude' },
        voice
      })
    ).toBe(false)
  })

  it('requires new consent after the shared Custom command changes', () => {
    const settings = settingsWith({ agentId: 'custom' })
    const voice = {
      aiCleanup: true,
      aiCleanupConsentAgent: resolveDictationCleanupTarget(settings)?.consentKey
    }
    expect(isDictationCleanupOn({ ...settings, voice })).toBe(true)
    expect(
      isDictationCleanupOn({
        ...settingsWith({ agentId: 'custom' }, 'another-agent {prompt}'),
        voice
      })
    ).toBe(false)
  })
})
