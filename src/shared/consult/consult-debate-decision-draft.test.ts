import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../agent-session-journal-types'
import { debateDecisionDraft } from './consult-debate-decision-draft'
import type { AgentJournalDebateRoundItem } from './consult-journal-items'

const words = {
  context: ({ lead, peer, topic }: { lead: string; peer: string; topic: string }) =>
    `${lead} and ${peer} debated: ${topic}`,
  openPoints: 'Still open:'
}

function round(topic: string): AgentJournalDebateRoundItem {
  return {
    kind: 'debate-round',
    debateId: 'd1',
    peerName: 'neon',
    topic,
    round: 3,
    rounds: 3,
    state: 'finished',
    summaryItemId: 'summary',
    decision: { state: 'available', decisionId: null, reason: null }
  }
}

function item(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
}

function point(state: 'open' | 'dismissed', text: string): AgentJournalRenderItem['body'] {
  return {
    kind: 'open-point',
    openPointId: text,
    peerName: 'neon',
    text,
    source: 'lead',
    sourceItemId: null,
    state,
    resolvedAt: null,
    deliveredToLead: false
  }
}

describe('debateDecisionDraft', () => {
  it('prefills from the summary and the points whose newest write is still open (SC-27)', () => {
    const items = [
      item('summary', {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'Use a per-worktree cache.' },
          { type: 'text', text: 'Evict on branch switch.' }
        ]
      }),
      item('p1', point('open', 'eviction cost')),
      item('p2', point('open', 'was resolved')),
      item('p2', point('dismissed', 'was resolved'))
    ]

    expect(debateDecisionDraft(round(' caches? '), items, 'Claude Code', words)).toEqual({
      title: 'caches?',
      context: 'Claude Code and neon debated: caches?',
      decision: 'Use a per-worktree cache.\n\nEvict on branch switch.',
      consequences: 'Still open:\n- eviction cost'
    })
  })

  it('caps a long topic title and leaves consequences empty with nothing open', () => {
    const draft = debateDecisionDraft(round('x'.repeat(200)), [], 'Codex', words)

    expect(draft.title).toHaveLength(120)
    expect(draft.title.endsWith('…')).toBe(true)
    expect(draft.decision).toBe('')
    expect(draft.consequences).toBe('')
  })
})
