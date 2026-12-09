import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../shared/agent-status-types'
import { frameAgentStatus } from './frame-agent-status'

const restored: AgentStatusEntry = {
  state: 'done',
  prompt: '',
  updatedAt: 1,
  stateStartedAt: 1,
  paneKey: 'tab::leaf',
  stateHistory: []
}

describe('frameAgentStatus', () => {
  it('names the frame worktree on a restored agent that carries none', () => {
    expect(frameAgentStatus({ ...restored, turnCompletedAt: 9 }, 'repo::/w')).toEqual({
      agentStatus: { ...restored, worktreeId: 'repo::/w' },
      projectedTurnCompletedAt: 9
    })
  })

  it('publishes nothing for a pane without a status', () => {
    expect(frameAgentStatus(undefined, 'repo::/w')).toEqual({})
  })
})
