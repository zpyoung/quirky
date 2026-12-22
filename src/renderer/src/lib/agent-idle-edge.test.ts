import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../shared/agent-status-types'
import { isClaudeIdleEdge } from './agent-idle-edge'

const row = (agentType: string): AgentStatusEntry => ({
  state: 'done',
  prompt: '',
  updatedAt: 1,
  stateStartedAt: 1,
  paneKey: 'tab:leaf',
  stateHistory: [],
  agentType
})

describe('agent idle edges', () => {
  it('recognizes Claude from its status row once its title drops the ✳ glyph', () => {
    expect(isClaudeIdleEdge('✳ Fix the parser', undefined)).toBe(true)
    expect(isClaudeIdleEdge('Fix the parser', row('claude'))).toBe(true)
    expect(isClaudeIdleEdge('Fix the parser', row('codex'))).toBe(false)
  })
})
