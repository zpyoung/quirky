import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/launch-chat-in-new-tab', () => ({
  chatLaunchRefusalText: (reason: string) => `refused:${reason}`
}))

import {
  chooseInitialContinuationAgent,
  hasSpecificStartDirectory,
  unsupportedChatStartDirectoryMessage
} from './agent-session-continuation-selection'

describe('chooseInitialContinuationAgent', () => {
  it('keeps the source Agent when it is available', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['codex', 'claude'],
        sourceAgent: 'claude',
        defaultAgent: 'codex'
      })
    ).toBe('claude')
  })

  it('falls back to the saved default and then the first available Agent', () => {
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['codex', 'claude'],
        sourceAgent: 'gemini',
        defaultAgent: 'claude'
      })
    ).toBe('claude')
    expect(
      chooseInitialContinuationAgent({
        availableAgents: ['codex'],
        sourceAgent: null,
        defaultAgent: 'blank'
      })
    ).toBe('codex')
  })
})

describe('hasSpecificStartDirectory', () => {
  it('treats the workspace root (with or without a trailing slash) as not specific', () => {
    expect(hasSpecificStartDirectory('/repo', '/repo')).toBe(false)
    expect(hasSpecificStartDirectory('/repo/', '/repo')).toBe(false)
    expect(hasSpecificStartDirectory(null, '/repo')).toBe(false)
    expect(hasSpecificStartDirectory(undefined, '/repo')).toBe(false)
  })

  it('treats a subdirectory or an unknown root as specific', () => {
    expect(hasSpecificStartDirectory('/repo/packages/app', '/repo')).toBe(true)
    expect(hasSpecificStartDirectory('/repo/packages/app', null)).toBe(true)
  })

  it('reuses the existing unsupported chat message', () => {
    expect(unsupportedChatStartDirectoryMessage()).toBe('refused:custom-start-directory')
  })
})
