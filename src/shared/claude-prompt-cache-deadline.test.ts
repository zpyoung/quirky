import { describe, expect, it } from 'vitest'
import {
  claudePromptCacheDeadline,
  type ClaudePromptCacheDeadlineInput
} from './claude-prompt-cache-deadline'

const settled: ClaudePromptCacheDeadlineInput = {
  ttlMs: 300_000,
  now: 1_000_000,
  agentType: 'claude',
  state: 'done',
  stateStartedAt: 1_000_000 - 60_000,
  local: true,
  ownerLive: true
}

describe('Claude prompt cache deadline', () => {
  it('counts the configured lifetime from when the settled turn began', () => {
    expect(claudePromptCacheDeadline(settled)).toBe(1_240_000)
  })

  it.each([
    ['the timer is off', { ttlMs: 0 }],
    ['the cache has run out', { stateStartedAt: 1_000_000 - 300_000 }],
    ['another agent', { agentType: 'codex' }],
    ['no agent identity', { agentType: undefined }],
    ['a turn still running', { state: 'working' }],
    ['an interrupted turn', { interrupted: true }],
    ['an agent behind an SSH connection', { local: false }],
    ['a pane nothing live backs', { ownerLive: false }]
  ])('gives no deadline for %s', (_label, change) => {
    expect(claudePromptCacheDeadline({ ...settled, ...change })).toBeUndefined()
  })
})
