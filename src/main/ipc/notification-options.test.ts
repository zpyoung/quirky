import { describe, expect, it } from 'vitest'
import { buildNotificationOptions } from './notification-options'

const base = {
  source: 'agent-task-complete' as const,
  repoLabel: 'quirky',
  worktreeLabel: 'fix-parser',
  agentType: 'claude',
  agentState: 'done' as const
}

describe('buildNotificationOptions agent label', () => {
  it('words a chat row as Chat on its engine', () => {
    expect(buildNotificationOptions({ ...base, chatProvider: true }).title).toBe(
      'quirky / fix-parser - Chat · Claude finished'
    )
  })

  it('adds the model to a chat row that reports one', () => {
    expect(buildNotificationOptions({ ...base, chatProvider: true, model: 'Opus 5.5' }).title).toBe(
      'quirky / fix-parser - Chat · Claude Opus 5.5 finished'
    )
  })

  it('keeps the engine label for a terminal agent', () => {
    expect(buildNotificationOptions({ ...base, model: 'Opus 5.5' }).title).toBe(
      'quirky / fix-parser - Claude finished'
    )
  })
})
