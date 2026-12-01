import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_SWITCH_ITEM_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import { STRUCTURED_CLIENT } from './structured-agent-session-rpc.test-fixture'
import {
  projectSwitchItem,
  projectSwitchItemEvent,
  projectSwitchItemHistory
} from './structured-agent-session-switch-item-capability'

const USER_ITEM: AgentJournalRenderItem = {
  itemId: 'user-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
}
const SWITCH_ITEM: AgentJournalRenderItem = {
  itemId: 'switch-1',
  revision: 2,
  sequence: 7,
  sequenceIndex: 1,
  observedAt: 9,
  body: {
    kind: 'switch',
    fromAgent: 'claude',
    toAgent: 'codex',
    fromSegmentId: 'seg_a',
    toSegmentId: 'seg_b',
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  }
}
const DOWNGRADED_ITEM: AgentJournalRenderItem = {
  ...SWITCH_ITEM,
  body: { kind: 'status', text: 'Switched Claude → Codex', tone: 'muted' }
}
const CURRENT_CLIENT = {
  ...STRUCTURED_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_CLIENT.clientCapabilities,
    AGENT_SESSION_SWITCH_ITEM_CAPABILITY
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

const history: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM, SWITCH_ITEM]) }
const batch: AgentSessionSubscribeEvent = {
  type: 'batch',
  sessionId: 'session-1',
  fence: 1,
  batch: {
    cursor: { epoch: 'a', sequence: 7 },
    items: [USER_ITEM, SWITCH_ITEM],
    removedItemIds: [],
    submissions: []
  }
}

describe('switch item capability at the RPC boundary', () => {
  it('publishes a muted status row naming both agents to a reader without the capability', () => {
    const projected = projectSwitchItemHistory(STRUCTURED_CLIENT, history)
    expect(projected.page.items).toEqual([USER_ITEM, DOWNGRADED_ITEM])
    expect(projected.page.items[0]).toBe(USER_ITEM)
    expect(SWITCH_ITEM.body.kind).toBe('switch')

    const event = projectSwitchItemEvent(STRUCTURED_CLIENT, batch)
    expect(event.type === 'batch' ? event.batch.items : []).toEqual([USER_ITEM, DOWNGRADED_ITEM])
    expect(projectSwitchItem(STRUCTURED_CLIENT, SWITCH_ITEM)).toEqual(DOWNGRADED_ITEM)
  })

  it('sets none of the status fields that carry meaning', () => {
    const downgraded = projectSwitchItem(STRUCTURED_CLIENT, SWITCH_ITEM)
    expect(downgraded?.body).not.toHaveProperty('contextClear')
    expect(downgraded?.body).not.toHaveProperty('turnLifecycle')
    expect(downgraded?.body).not.toHaveProperty('providerFrame')
    expect(downgraded?.body).not.toHaveProperty('threadGoal')
  })

  it.each([
    ['capable client', CURRENT_CLIENT],
    ['in-process caller', {}]
  ] as const)('hands a %s the same objects back', (_label, ctx) => {
    expect(projectSwitchItemHistory(ctx, history)).toBe(history)
    expect(projectSwitchItemEvent(ctx, batch)).toBe(batch)
    expect(projectSwitchItem(ctx, SWITCH_ITEM)).toBe(SWITCH_ITEM)
  })

  it('returns the same object when nothing needs downgrading', () => {
    const plain: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM]) }
    expect(projectSwitchItemHistory(STRUCTURED_CLIENT, plain)).toBe(plain)
    expect(projectSwitchItem(STRUCTURED_CLIENT, null)).toBeNull()
  })
})
