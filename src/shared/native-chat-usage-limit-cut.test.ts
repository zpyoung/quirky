import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from './agent-session-failure'
import { agentSessionFailureWords } from './agent-session-failure-words'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { latestNativeChatSavedAccountUsageLimitCut } from './native-chat-usage-limit-cut'

const turn: AgentJournalRenderItem = {
  itemId: 'failed-root',
  revision: 2,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'turn', turnId: 'provider-turn', state: 'completed', outcome: 'failure' }
}
const limit: AgentJournalRenderItem = {
  itemId: 'limit',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  turnScope: { kind: 'turn', turnItemId: turn.itemId },
  body: {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact('usageLimitReached'), { surface: 'row' })
  }
}
const nextRequest: AgentJournalRenderItem = {
  itemId: 'next-request',
  revision: 1,
  sequence: 3,
  observedAt: 3,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Do something else' }] }
}
const engineSwitch: AgentJournalRenderItem = {
  itemId: 'engine-switch',
  revision: 1,
  sequence: 3,
  observedAt: 3,
  body: {
    kind: 'switch',
    fromAgent: 'claude',
    toAgent: 'codex',
    fromSegmentId: 'claude',
    toSegmentId: 'codex',
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  }
}

describe('saved-account usage-limit continuation', () => {
  it('names the current failed root turn, not a quota-like message or a child’s usage limit', () => {
    expect(latestNativeChatSavedAccountUsageLimitCut([turn, limit], [])?.turnItemId).toBe(
      turn.itemId
    )
    expect(
      latestNativeChatSavedAccountUsageLimitCut([turn, { ...limit, agentId: 'worker' }], [])
    ).toBeNull()
    const generic: AgentJournalRenderItem = {
      ...limit,
      body: { kind: 'status', text: '429: rate limit exceeded' }
    }
    expect(latestNativeChatSavedAccountUsageLimitCut([turn, generic], [])).toBeNull()
  })

  it('leaves the old cut behind after a new request, unsettled submission, or engine switch', () => {
    expect(latestNativeChatSavedAccountUsageLimitCut([turn, limit, nextRequest], [])).toBeNull()
    expect(
      latestNativeChatSavedAccountUsageLimitCut([turn, limit], [{ dispatchState: 'pending' }])
    ).toBeNull()
    expect(latestNativeChatSavedAccountUsageLimitCut([turn, limit, engineSwitch], [])).toBeNull()
  })
})
