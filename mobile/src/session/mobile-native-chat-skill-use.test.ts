import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { selectMobileSkillUses } from './mobile-native-chat-skill-use'

function item(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
}

describe('selectMobileSkillUses', () => {
  it('keys each skill use by the row the transcript draws for it', () => {
    const use = {
      kind: 'skill-use' as const,
      name: 'pdf',
      path: '/skills/pdf/SKILL.md',
      origin: 'agent' as const
    }
    const uses = selectMobileSkillUses([
      item('a', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }),
      item('b', use)
    ])
    expect([...uses.keys()]).toEqual(['b'])
    expect(uses.get('b')).toEqual(use)
  })

  it('reads nothing before the journal loads', () => {
    expect(selectMobileSkillUses(undefined).size).toBe(0)
  })
})
