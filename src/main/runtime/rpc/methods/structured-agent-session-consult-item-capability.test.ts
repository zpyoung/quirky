import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { AGENT_SESSION_CONSULT_ITEMS_CAPABILITY } from '../../../../shared/consult/consult-capability'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session-wire'
import { STRUCTURED_CLIENT } from './structured-agent-session-rpc.test-fixture'
import {
  projectConsultItem,
  projectConsultItemEvent,
  projectConsultItemHistory
} from './structured-agent-session-consult-item-capability'

function item(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
}

const USER_ITEM = item('user-1', {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
})
const PEER_CARD = item('card-1', {
  kind: 'peer-card',
  consultId: 'consult-1',
  peerSessionId: 'peer-session-1',
  peer: {
    name: 'fable',
    agent: 'claude',
    model: 'claude-fable-5-2',
    effort: null,
    color: 'peer-2',
    harnessVersion: null
  },
  askedBy: 'lead',
  brief: 'Is it safe?',
  debate: null,
  state: 'replied',
  activity: null,
  reply: `not safe, renewLease releases the lock ${'x'.repeat(400)}`,
  failure: null,
  usage: null,
  modelChangedFrom: null,
  startedAt: 1,
  finishedAt: 2
})
const DEBATE_ROUND = item('round-1', {
  kind: 'debate-round',
  debateId: 'debate-1',
  peerName: 'neon',
  topic: 'Locks',
  round: 2,
  rounds: 3,
  state: 'running',
  summaryItemId: null,
  decision: { state: 'unavailable', decisionId: null, reason: null }
})
const OPEN_POINT = item('open-1', {
  kind: 'open-point',
  openPointId: 'point-1',
  peerName: 'neon',
  text: 'the renew holds the lock',
  source: 'lead',
  sourceItemId: null,
  state: 'sided-peer',
  resolvedAt: 3,
  deliveredToLead: false
})

const status = (source: AgentJournalRenderItem, text: string): AgentJournalRenderItem => ({
  ...source,
  body: { kind: 'status', text, tone: 'muted' }
})
const DOWNGRADED = [
  USER_ITEM,
  status(PEER_CARD, `fable replied: not safe, renewLease releases the lock ${'x'.repeat(261)}`),
  status(DEBATE_ROUND, 'Debate with neon · round 2 of 3 (running)'),
  status(OPEN_POINT, 'Resolved: sided with neon on the renew holds the lock')
]
const ITEMS = [USER_ITEM, PEER_CARD, DEBATE_ROUND, OPEN_POINT]

const CURRENT_CLIENT = {
  ...STRUCTURED_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_CLIENT.clientCapabilities,
    AGENT_SESSION_CONSULT_ITEMS_CAPABILITY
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

const history: AgentSessionHistoryResult = { ok: true, page: page(ITEMS) }
const batch: AgentSessionSubscribeEvent = {
  type: 'batch',
  sessionId: 'session-1',
  fence: 1,
  batch: { cursor: { epoch: 'a', sequence: 7 }, items: ITEMS, removedItemIds: [], submissions: [] }
}
const snapshot: AgentSessionSubscribeEvent = {
  type: 'snapshot',
  sessionId: 'session-1',
  fence: 1,
  page: page(ITEMS)
}

describe('consult items at the RPC boundary', () => {
  it('publishes a muted status row for each consult item across history, subscribe and item', () => {
    expect(projectConsultItemHistory(STRUCTURED_CLIENT, history).page.items).toEqual(DOWNGRADED)

    const projectedBatch = projectConsultItemEvent(STRUCTURED_CLIENT, batch)
    expect(projectedBatch.type === 'batch' ? projectedBatch.batch.items : []).toEqual(DOWNGRADED)
    const projectedSnapshot = projectConsultItemEvent(STRUCTURED_CLIENT, snapshot)
    expect(projectedSnapshot.type === 'snapshot' ? projectedSnapshot.page.items : []).toEqual(
      DOWNGRADED
    )

    expect(projectConsultItem(STRUCTURED_CLIENT, OPEN_POINT)).toEqual(DOWNGRADED[3])
    // the journal's own object keeps its canonical body
    expect(PEER_CARD.body.kind).toBe('peer-card')
  })

  it('sets none of the status fields that carry meaning', () => {
    const body = projectConsultItem(STRUCTURED_CLIENT, PEER_CARD)?.body
    for (const field of ['contextClear', 'turnLifecycle', 'providerFrame', 'threadGoal']) {
      expect(body).not.toHaveProperty(field)
    }
  })

  it.each([
    ['capable client', CURRENT_CLIENT],
    ['in-process caller', {}]
  ] as const)('hands a %s the same objects back', (_label, ctx) => {
    expect(projectConsultItemHistory(ctx, history)).toBe(history)
    expect(projectConsultItemEvent(ctx, batch)).toBe(batch)
    expect(projectConsultItem(ctx, PEER_CARD)).toBe(PEER_CARD)
  })

  it('returns the same object when nothing needs downgrading', () => {
    const plain: AgentSessionHistoryResult = { ok: true, page: page([USER_ITEM]) }
    expect(projectConsultItemHistory(STRUCTURED_CLIENT, plain)).toBe(plain)
    expect(projectConsultItem(STRUCTURED_CLIENT, null)).toBeNull()
  })
})
