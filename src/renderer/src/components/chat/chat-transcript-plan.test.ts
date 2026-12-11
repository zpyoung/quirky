import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { projectChatTurns } from './chat-turns'
import { planChatTranscript, type ChatTranscriptPlan } from './chat-transcript-plan'

let sequence = 0

function row(
  itemId: string,
  body: AgentJournalItemBody,
  extra: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, body, sequence, observedAt: 1000 + sequence, ...extra }
}

const user = (itemId: string) =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'ship it' }] })

const reply = (itemId: string, ...texts: string[]) =>
  row(itemId, {
    kind: 'message',
    role: 'assistant',
    blocks: texts.map((text) => ({ type: 'text' as const, text }))
  })

const call = (itemId: string) =>
  row(itemId, { kind: 'tool-call', name: 'Bash', input: { command: 'ls' }, callId: itemId })

/** Each planned row as what it draws: `user`, `prose:<itemId>`, `run:<itemIds>`, `stamp`. */
function drawn(plan: ChatTranscriptPlan, turnKey: string): string[] {
  return (plan.rowsByTurn.get(turnKey) ?? []).map((planned) => {
    if (planned.kind === 'stamp') {
      return 'stamp'
    }
    if (planned.kind === 'run') {
      return `run:${planned.stepKeys
        .map((key) => {
          const source = plan.sources.get(key)
          return source?.kind === 'call' ? source.call.itemId : '?'
        })
        .join(',')}`
    }
    const source = plan.sources.get(planned.sourceKey)
    if (source?.kind === 'user') {
      return 'user'
    }
    return source?.kind === 'block' && source.block.type === 'prose'
      ? `prose:${source.block.itemId}`
      : planned.kind
  })
}

describe('planChatTranscript', () => {
  it('draws prose as bubbles with one run between the first two (SC-1)', () => {
    sequence = 0
    const turns = projectChatTurns(
      [
        user('u1'),
        reply('a1', 'Reading how native chat ships skills.'),
        call('c1'),
        call('c2'),
        call('c3'),
        reply('a2', 'The map confirms it.'),
        reply('a3', 'Here is the answer.')
      ],
      { sessionAgent: 'claude' }
    )
    const plan = planChatTranscript(turns, { sessionId: 's1', epoch: 1 })
    expect(drawn(plan, 'turn-u1')).toEqual([
      'stamp',
      'user',
      'prose:a1',
      'run:c1,c2,c3',
      'prose:a2',
      'prose:a3'
    ])
  })

  it('keeps a bubble key when the reply grows a second block', () => {
    sequence = 0
    const scope = { sessionId: 's1', epoch: 1 }
    const before = planChatTranscript(
      projectChatTurns([user('u1'), reply('a1', 'First.')], { sessionAgent: 'claude' }),
      scope
    )
    sequence = 0
    const after = planChatTranscript(
      projectChatTurns([user('u1'), reply('a1', 'First.', 'Second.')], { sessionAgent: 'claude' }),
      scope
    )
    const bubbles = (plan: ChatTranscriptPlan) =>
      (plan.rowsByTurn.get('turn-u1') ?? []).filter((planned) => planned.kind === 'bubble')
    expect(bubbles(after)).toHaveLength(3)
    expect(bubbles(after).slice(0, 2)).toEqual(bubbles(before))
  })
})
