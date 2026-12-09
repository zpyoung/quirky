import { describe, expect, it } from 'vitest'
import { titlePresentsAgent } from './agent-title-evidence'

describe('titlePresentsAgent', () => {
  it.each([
    ['codex working', 'codex'],
    ['\u280b Codex', 'codex'],
    ['Codex: fix cursor offsets', 'codex'],
    ['\u2809 Codex \u2014 refactoring', 'codex'],
    ['copilot waiting', 'copilot'],
    ['\u2726 Gemini CLI', 'gemini'],
    ['ssh host | opencode ready', 'opencode']
  ] as const)('accepts %s as %s', (title, agent) => {
    expect(titlePresentsAgent(title, agent)).toBe(true)
  })

  it.each([
    ['\u280b Fix codex false notifications', 'codex'],
    ['\u280b compare Opencode and Claude Code', 'opencode'],
    ['\u280b port the claude prompt', 'claude']
  ] as const)('rejects a mention in task text: %s', (title, agent) => {
    expect(titlePresentsAgent(title, agent)).toBe(false)
  })
})
