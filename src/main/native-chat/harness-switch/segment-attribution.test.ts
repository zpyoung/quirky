import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionDormantSegment } from '../../../shared/agent-session-segment'
import { segmentOfItem, segmentsAfterItem } from './segment-attribution'

let sequence = 0

function item(itemId: string, body: AgentJournalItemBody): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, sequence, observedAt: sequence, body }
}

const message = (itemId: string, role: 'user' | 'assistant') =>
  item(itemId, { kind: 'message', role, blocks: [{ type: 'text', text: itemId }] })

function switchRow(
  itemId: string,
  from: { agent: string; segment: string },
  to: { agent: string; segment: string }
): AgentJournalRenderItem {
  return item(itemId, {
    kind: 'switch',
    fromAgent: from.agent,
    toAgent: to.agent,
    fromSegmentId: from.segment,
    toSegmentId: to.segment,
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  })
}

function dormant(segmentId: string, provider: string): AgentSessionDormantSegment {
  return {
    segmentId,
    provider,
    providerHandleChain: [],
    accountHome: { variable: 'HOME_VAR', path: `/home/${provider}` },
    endedAtFence: 1,
    endedAfterItemId: null
  }
}

function record(overrides: Partial<AgentSessionRecord>): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId: 'claude_chat',
    provider: 'claude',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo_1::/tmp/wt',
      workspaceKind: 'folder'
    },
    providerHandleChain: [],
    accountHome: { variable: 'HOME_VAR', path: '/home/claude' },
    lease: {
      sessionId: 'claude_chat',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'key-1',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const CLAUDE = { agent: 'claude', segment: 'seg_claude' }
const CODEX = { agent: 'codex', segment: 'seg_codex' }
const OMP = { agent: 'omp', segment: 'seg_omp' }

describe('segmentOfItem', () => {
  it('attributes every item of a chat that never switched to its live segment', () => {
    const items = [message('u1', 'user'), message('a1', 'assistant')]
    const live = record({})
    expect(segmentOfItem(items, live, 'a1')).toEqual({
      segmentId: null,
      agent: 'claude',
      live: true,
      dormant: null
    })
  })

  it('attributes items before the first switch to the segment the switch left', () => {
    const items = [
      message('u1', 'user'),
      message('a1', 'assistant'),
      switchRow('switch:1', CLAUDE, CODEX),
      message('u2', 'user')
    ]
    const switched = record({
      provider: 'codex',
      liveSegmentId: 'seg_codex',
      dormantSegments: [dormant('seg_claude', 'claude')]
    })
    const before = segmentOfItem(items, switched, 'u1')
    expect(before).toMatchObject({ segmentId: 'seg_claude', agent: 'claude', live: false })
    expect(before?.dormant?.segmentId).toBe('seg_claude')
    expect(segmentOfItem(items, switched, 'u2')).toMatchObject({
      segmentId: 'seg_codex',
      agent: 'codex',
      live: true,
      dormant: null
    })
  })

  it('attributes a switch row to the segment it went to', () => {
    const items = [message('u1', 'user'), switchRow('switch:1', CLAUDE, CODEX)]
    const switched = record({
      provider: 'codex',
      liveSegmentId: 'seg_codex',
      dormantSegments: [dormant('seg_claude', 'claude')]
    })
    expect(segmentOfItem(items, switched, 'switch:1')).toMatchObject({
      segmentId: 'seg_codex',
      live: true
    })
  })

  it('follows the nearest earlier switch through several, including a switch back', () => {
    const items = [
      message('u1', 'user'),
      switchRow('switch:1', CLAUDE, OMP),
      message('u2', 'user'),
      switchRow('switch:2', OMP, CODEX),
      message('u3', 'user'),
      switchRow('switch:3', CODEX, { agent: 'omp', segment: 'seg_omp' }),
      message('u4', 'user')
    ]
    const current = record({
      provider: 'omp',
      liveSegmentId: 'seg_omp',
      dormantSegments: [dormant('seg_claude', 'claude'), dormant('seg_codex', 'codex')]
    })
    expect(segmentOfItem(items, current, 'u1')).toMatchObject({ segmentId: 'seg_claude' })
    expect(segmentOfItem(items, current, 'u2')).toMatchObject({ segmentId: 'seg_omp', live: true })
    expect(segmentOfItem(items, current, 'u3')).toMatchObject({
      segmentId: 'seg_codex',
      agent: 'codex',
      live: false
    })
    expect(segmentOfItem(items, current, 'u4')).toMatchObject({ segmentId: 'seg_omp', live: true })
  })

  it('names the agent from the switch rows when the segment is no longer recorded', () => {
    const items = [message('u1', 'user'), switchRow('switch:1', CLAUDE, CODEX)]
    const switched = record({ provider: 'codex', liveSegmentId: 'seg_codex', dormantSegments: [] })
    expect(segmentOfItem(items, switched, 'u1')).toEqual({
      segmentId: 'seg_claude',
      agent: 'claude',
      live: false,
      dormant: null
    })
  })

  it('keeps the turns ahead of a rewind-origin row on the harness the rewind returned to', () => {
    const items = [
      message('u1', 'user'),
      message('a1', 'assistant'),
      item('switch:1', {
        kind: 'switch',
        fromAgent: 'omp',
        toAgent: 'omp',
        fromSegmentId: 'seg_omp',
        toSegmentId: 'seg_omp',
        resumed: false,
        permission: null,
        handoff: { state: 'pending' },
        origin: 'rewind'
      })
    ]
    const rewound = record({ provider: 'omp', liveSegmentId: 'seg_omp', dormantSegments: [] })
    expect(segmentOfItem(items, rewound, 'a1')).toEqual({
      segmentId: 'seg_omp',
      agent: 'omp',
      live: true,
      dormant: null
    })
  })

  it('reads the first switch row as the harness that made every earlier turn, so a row naming the discarded harness there misattributes them', () => {
    const items = [message('u1', 'user'), switchRow('switch:1', CODEX, OMP)]
    const rewound = record({ provider: 'omp', liveSegmentId: 'seg_omp', dormantSegments: [] })
    expect(segmentOfItem(items, rewound, 'u1')).toMatchObject({ agent: 'codex', live: false })
  })

  it('is null for an item the journal does not have', () => {
    expect(segmentOfItem([message('u1', 'user')], record({}), 'missing')).toBeNull()
  })
})

describe('segmentsAfterItem', () => {
  it('lists the segments the journal switches to after the item', () => {
    const items = [
      message('u1', 'user'),
      switchRow('switch:1', CLAUDE, CODEX),
      message('u2', 'user'),
      switchRow('switch:2', CODEX, OMP),
      message('u3', 'user')
    ]
    expect([...segmentsAfterItem(items, 'u1')]).toEqual(['seg_codex', 'seg_omp'])
    expect([...segmentsAfterItem(items, 'u2')]).toEqual(['seg_omp'])
    expect(segmentsAfterItem(items, 'u3').size).toBe(0)
    expect(segmentsAfterItem(items, 'missing').size).toBe(0)
  })
})
