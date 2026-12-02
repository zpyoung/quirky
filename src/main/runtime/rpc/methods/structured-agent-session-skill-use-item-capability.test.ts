import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY } from '../../../../shared/native-chat-shared-skills'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import { STRUCTURED_CLIENT } from './structured-agent-session-rpc.test-fixture'
import {
  projectSkillUseItem,
  projectSkillUseItemEvent,
  projectSkillUseItemHistory
} from './structured-agent-session-skill-use-item-capability'

const USER_ITEM: AgentJournalRenderItem = {
  itemId: 'user-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
}
const SKILL_USE_ITEM: AgentJournalRenderItem = {
  itemId: 'skill-use:m1:0',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'skill-use',
    name: 'review',
    path: '/skills/review/SKILL.md',
    source: { kind: 'personal', label: 'Personal' },
    origin: 'picked'
  }
}
const DOWNGRADED_ITEM: AgentJournalRenderItem = {
  ...SKILL_USE_ITEM,
  body: { kind: 'status', text: 'Used skill review', tone: 'muted' }
}
const CURRENT_CLIENT = {
  ...STRUCTURED_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_CLIENT.clientCapabilities,
    AGENT_SESSION_SKILL_USE_ITEM_CAPABILITY
  ]
}

function page(items: AgentJournalRenderItem[]): AgentSessionHistoryPage {
  return {
    sessionId: 'session-1',
    epoch: 'a',
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: { epoch: 'a', sequence: 0 } },
    hasOlder: false,
    hasNewer: false
  }
}

const history: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM, SKILL_USE_ITEM]) }
const batch: AgentSessionSubscribeEvent = {
  type: 'batch',
  sessionId: 'session-1',
  fence: 1,
  batch: {
    cursor: { epoch: 'a', sequence: 2 },
    items: [USER_ITEM, SKILL_USE_ITEM],
    removedItemIds: [],
    submissions: []
  }
}

describe('skill-use item capability at the RPC boundary', () => {
  it('publishes a muted "Used skill" status row to a reader without the capability', () => {
    const projected = projectSkillUseItemHistory(STRUCTURED_CLIENT, history)
    expect(projected.page.items).toEqual([USER_ITEM, DOWNGRADED_ITEM])
    expect(projected.page.items[0]).toBe(USER_ITEM)
    expect(SKILL_USE_ITEM.body.kind).toBe('skill-use')

    const event = projectSkillUseItemEvent(STRUCTURED_CLIENT, batch)
    expect(event.type === 'batch' ? event.batch.items : []).toEqual([USER_ITEM, DOWNGRADED_ITEM])
  })

  it.each([
    ['capable client', CURRENT_CLIENT],
    ['in-process caller', {}]
  ] as const)('hands a %s the same objects back', (_label, ctx) => {
    expect(projectSkillUseItemHistory(ctx, history)).toBe(history)
    expect(projectSkillUseItemEvent(ctx, batch)).toBe(batch)
  })

  it('returns the same object when nothing needs downgrading', () => {
    const plain: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM]) }
    expect(projectSkillUseItemHistory(STRUCTURED_CLIENT, plain)).toBe(plain)
  })

  it('downgrades a single `agentSession.item` reply for a reader without the capability', () => {
    expect(projectSkillUseItem(STRUCTURED_CLIENT, SKILL_USE_ITEM)).toEqual(DOWNGRADED_ITEM)
    expect(projectSkillUseItem(STRUCTURED_CLIENT, USER_ITEM)).toBe(USER_ITEM)
    expect(projectSkillUseItem(STRUCTURED_CLIENT, null)).toBeNull()
    expect(projectSkillUseItem(CURRENT_CLIENT, SKILL_USE_ITEM)).toBe(SKILL_USE_ITEM)
    expect(projectSkillUseItem({}, SKILL_USE_ITEM)).toBe(SKILL_USE_ITEM)
  })
})
