import { describe, expect, it } from 'vitest'
import { isAdmissibleAgentJournalItemBody } from './agent-session-journal-schemas'
import { isV1ChatItemKind } from './agent-session-journal-v1-items'
import {
  AGENT_JOURNAL_SKILL_USE_ITEM_ARM,
  skillUseItemDowngradeText,
  skillUseItemIdentity,
  type AgentJournalSkillUseItem
} from './agent-session-skill-use-item'
import { projectStructuredItemToNativeChat } from './structured-agent-session-projection'

function skillUseItem(overrides: Partial<AgentJournalSkillUseItem> = {}): AgentJournalSkillUseItem {
  return {
    kind: 'skill-use',
    name: 'pdf',
    path: '/home/me/.claude/skills/pdf/SKILL.md',
    source: { kind: 'personal', label: 'Personal' },
    origin: 'picked',
    ...overrides
  }
}

describe('the skill-use journal item', () => {
  it('accepts a picked and an agent-chosen use, with or without a source tag', () => {
    for (const item of [
      skillUseItem(),
      skillUseItem({ origin: 'agent' }),
      skillUseItem({ source: undefined }),
      skillUseItem({ source: { kind: 'plugin', label: 'quirk' } })
    ]) {
      expect(AGENT_JOURNAL_SKILL_USE_ITEM_ARM.safeParse(item).success).toBe(true)
      expect(isAdmissibleAgentJournalItemBody(item)).toBe(true)
    }
  })

  it.each([
    ['an unknown origin', { origin: 'queued' }],
    ['an empty name', { name: '' }],
    ['an empty path', { path: '' }],
    ['a source of an unknown kind', { source: { kind: 'remote', label: 'x' } }],
    ['a source with no label', { source: { kind: 'personal' } }]
  ])('rejects %s', (_name, overrides) => {
    const item = { ...skillUseItem(), ...overrides }
    expect(AGENT_JOURNAL_SKILL_USE_ITEM_ARM.safeParse(item).success).toBe(false)
    expect(isAdmissibleAgentJournalItemBody(item)).toBe(false)
  })

  it('is not a v1 chat item, so older v1 readers get the downgrade instead of an unknown kind', () => {
    expect(isV1ChatItemKind('skill-use')).toBe(false)
  })

  it('keys its identity on the suffix it is given', () => {
    expect(skillUseItemIdentity('msg-1:0')).toEqual({
      provider: 'quirky',
      clientMessageId: 'skill-use:msg-1:0'
    })
  })
})

describe('the words for a skill use', () => {
  it('names the skill', () => {
    expect(skillUseItemDowngradeText(skillUseItem())).toBe('Used skill pdf')
  })

  it('draws as a system row in the shared projection', () => {
    const projected = projectStructuredItemToNativeChat({
      itemId: 'item-skill-use-1',
      revision: 1,
      sequence: 4,
      observedAt: 1_000,
      body: skillUseItem({ name: 'quirk:brainstorming' })
    })
    expect(projected?.role).toBe('system')
    expect(projected?.blocks).toEqual([{ type: 'text', text: 'Used skill quirk:brainstorming' }])
  })
})
