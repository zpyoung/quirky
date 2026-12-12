import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  ActivityEntry,
  OrchestratorState,
  Workstream
} from '../../../../shared/fork-workstreams/workstream-types'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { ChatBlock, ChatTurn } from '../chat/chat-turns'
import { workstreamOrchestratorNotice } from './use-workstream-orchestrator-notice'
import {
  interleaveDecisionBatches,
  interleaveLiaisonSettlements,
  interleaveWorkstreamActivity,
  liaisonSettledDecisions,
  sentDecisionBatches,
  workstreamForLiaisonSession,
  workstreamForOrchestratorSession
} from './workstream-activity-interleave'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString()

function prose(itemId: string): ChatBlock {
  return { type: 'prose', itemId, part: 0, text: itemId, streaming: false, observedAt: T0 }
}

function journalItem(
  itemId: string,
  offsetSeconds: number
): Pick<AgentJournalRenderItem, 'itemId' | 'observedAt'> {
  return { itemId, observedAt: T0 + offsetSeconds * 1000 }
}

function turn(key: string, offsetSeconds: number, blocks: ChatBlock[]): ChatTurn {
  return {
    key,
    at: T0 + offsetSeconds * 1000,
    startedAt: T0 + offsetSeconds * 1000,
    user: null,
    blocks,
    end: null,
    agent: 'claude',
    beforeSwitch: false,
    switched: false,
    laterTurns: 0,
    recordRunning: false,
    turnId: null
  }
}

function entry(offsetSeconds: number, summary: string): ActivityEntry {
  return { at: at(offsetSeconds), kind: 'milestone', summary, subject: null }
}

function describeBlocks(blocks: readonly ChatBlock[]): string[] {
  return blocks.map((block) =>
    block.type === 'workstream-activity'
      ? `activity:${block.entry.summary}`
      : block.type === 'workstream-decision-batch'
        ? `batch:${block.batchId}`
        : block.type === 'workstream-settled-for-you'
          ? `settled:${block.decisionId}`
          : block.type === 'prose'
            ? block.itemId
            : block.type
  )
}

function workstream(state: OrchestratorState, sessionId: string | null = 'orch'): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'local',
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:/tmp/ws', folderPath: '/tmp/ws' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: sessionId,
      providerSessionId: null,
      state,
      restarts: []
    },
    runId: 'run-1',
    members: [],
    todos: [],
    activity: []
  }
}

describe('interleaveWorkstreamActivity', () => {
  const items = [journalItem('a', 10), journalItem('b', 30)]

  it('places an entry between the blocks around its timestamp', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveWorkstreamActivity(turns, [entry(20, 'mid')], items)
    expect(describeBlocks(result.blocks)).toEqual(['a', 'activity:mid', 'b'])
  })

  it('orders workstream activity against the time of an inline bot draft', () => {
    const turns = [
      turn('t1', 0, [
        prose('a'),
        {
          type: 'avatar-bot-draft',
          draft: {
            id: 'draft',
            name: 'Watcher',
            instructions: 'Watch tests.',
            channels: ['home'],
            schedule: null,
            template: null,
            createdAt: T0 + 20_000,
            state: 'pending'
          }
        },
        prose('b')
      ])
    ]
    const [result] = interleaveWorkstreamActivity(turns, [entry(15, 'before draft')], items)
    expect(describeBlocks(result.blocks)).toEqual([
      'a',
      'activity:before draft',
      'avatar-bot-draft',
      'b'
    ])
  })

  it('puts an entry before the first block or after the last one when it falls outside them', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveWorkstreamActivity(
      turns,
      [entry(5, 'early'), entry(90, 'late')],
      items
    )
    expect(describeBlocks(result.blocks)).toEqual(['activity:early', 'a', 'b', 'activity:late'])
  })

  it('keeps recorded order for entries with equal timestamps', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveWorkstreamActivity(
      turns,
      [entry(20, 'first'), entry(20, 'second'), entry(20, 'third')],
      items
    )
    expect(describeBlocks(result.blocks)).toEqual([
      'a',
      'activity:first',
      'activity:second',
      'activity:third',
      'b'
    ])
  })

  it('orders an entry after a block with the same timestamp', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveWorkstreamActivity(turns, [entry(10, 'tie')], items)
    expect(describeBlocks(result.blocks)).toEqual(['a', 'activity:tie', 'b'])
  })

  it('sorts out-of-order entries by time', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveWorkstreamActivity(
      turns,
      [entry(25, 'later'), entry(15, 'sooner')],
      items
    )
    expect(describeBlocks(result.blocks)).toEqual(['a', 'activity:sooner', 'activity:later', 'b'])
  })

  it('routes each entry to the turn that was open at its time', () => {
    const turns = [turn('t1', 0, [prose('a')]), turn('t2', 100, [prose('c')])]
    const result = interleaveWorkstreamActivity(
      turns,
      [entry(50, 'in-first'), entry(150, 'in-second')],
      [journalItem('a', 10), journalItem('c', 110)]
    )
    expect(describeBlocks(result[0].blocks)).toEqual(['a', 'activity:in-first'])
    expect(describeBlocks(result[1].blocks)).toEqual(['c', 'activity:in-second'])
  })

  it('leaves turns untouched with no activity, no turns or no parseable timestamps', () => {
    const turns = [turn('t1', 0, [prose('a')])]
    expect(interleaveWorkstreamActivity(turns, [], items)).toBe(turns)
    expect(interleaveWorkstreamActivity([], [entry(1, 'x')], items)).toEqual([])
    const broken: ActivityEntry = { ...entry(1, 'x'), at: 'not a date' }
    expect(interleaveWorkstreamActivity(turns, [broken], items)).toBe(turns)
  })

  it('does not mutate the projected turns', () => {
    const turns = [turn('t1', 0, [prose('a')])]
    interleaveWorkstreamActivity(turns, [entry(50, 'x')], items)
    expect(turns[0].blocks).toHaveLength(1)
  })
})

describe('workstreamForOrchestratorSession', () => {
  it('finds the workstream only for its orchestrator session', () => {
    const byId = { 'ws-1': workstream('running') }
    expect(workstreamForOrchestratorSession(byId, 'orch')).toBe(byId['ws-1'])
    expect(workstreamForOrchestratorSession(byId, 'someone-else')).toBeNull()
  })

  it('ignores archived workstreams', () => {
    const byId = { 'ws-1': { ...workstream('running'), archivedAt: at(0) } }
    expect(workstreamForOrchestratorSession(byId, 'orch')).toBeNull()
  })
})

describe('workstreamOrchestratorNotice', () => {
  it('appears while the orchestrator is restarting', () => {
    expect(workstreamOrchestratorNotice(workstream('restarting'))).toMatchObject({
      key: 'workstream-orchestrator-restarting'
    })
  })

  it('appears without an action once the orchestrator has stopped', () => {
    const notice = workstreamOrchestratorNotice(workstream('stopped'))
    expect(notice).toMatchObject({ key: 'workstream-orchestrator-stopped', kind: 'error' })
    expect(notice?.action).toBeUndefined()
  })

  it.each(['running', 'starting'] as const)('is absent while the orchestrator is %s', (state) => {
    expect(workstreamOrchestratorNotice(workstream(state))).toBeNull()
  })

  it('is absent for a chat that is no workstream orchestrator', () => {
    expect(workstreamOrchestratorNotice(null)).toBeNull()
  })
})

function batchedDecision(id: string, batchId: string | null, sentOffset: number | null): Decision {
  return {
    id,
    number: 1,
    question: 'Question?',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'waiting-on-you',
    askId: null,
    batchId,
    sentAt: sentOffset === null ? null : at(sentOffset),
    settlement: null,
    history: [],
    retired: false,
    createdAt: at(0),
    updatedAt: at(0)
  }
}

describe('workstreamForLiaisonSession', () => {
  const liaison = {
    agent: 'claude',
    model: null,
    agentSessionId: 'liaison',
    providerSessionId: null,
    runId: 'run-1',
    state: 'running' as const,
    restarts: []
  }

  it('finds the workstream only for its liaison session, never for its orchestrator', () => {
    const byId = { 'ws-1': { ...workstream('running'), liaison } }
    expect(workstreamForLiaisonSession(byId, 'liaison')).toBe(byId['ws-1'])
    expect(workstreamForLiaisonSession(byId, 'orch')).toBeNull()
    expect(workstreamForLiaisonSession({ 'ws-1': workstream('running') }, 'liaison')).toBeNull()
  })

  it('ignores archived workstreams', () => {
    const byId = { 'ws-1': { ...workstream('running'), liaison, archivedAt: at(0) } }
    expect(workstreamForLiaisonSession(byId, 'liaison')).toBeNull()
  })
})

describe('sentDecisionBatches', () => {
  it('lists each sent batch once at its earliest send time, oldest first', () => {
    const batches = sentDecisionBatches([
      batchedDecision('d1', 'b2', 80),
      batchedDecision('d2', 'b1', 20),
      batchedDecision('d3', 'b2', 70),
      batchedDecision('d4', 'b3', null),
      batchedDecision('d5', null, null)
    ])
    expect(batches).toEqual([
      { batchId: 'b1', sentAt: at(20) },
      { batchId: 'b2', sentAt: at(70) }
    ])
  })
})

describe('interleaveDecisionBatches', () => {
  const items = [journalItem('a', 10), journalItem('b', 30)]

  it('places a sent batch among the liaison chat blocks at its send time', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveDecisionBatches(
      turns,
      'ws-1',
      [batchedDecision('d1', 'b1', 20)],
      items
    )
    expect(describeBlocks(result.blocks)).toEqual(['a', 'batch:b1', 'b'])
    expect(result.blocks[1]).toEqual({
      type: 'workstream-decision-batch',
      workstreamId: 'ws-1',
      batchId: 'b1'
    })
  })

  it('routes each batch to the turn that was open when it was sent', () => {
    const turns = [turn('t1', 0, [prose('a')]), turn('t2', 100, [prose('c')])]
    const result = interleaveDecisionBatches(
      turns,
      'ws-1',
      [batchedDecision('d1', 'b1', 50), batchedDecision('d2', 'b2', 150)],
      [journalItem('a', 10), journalItem('c', 110)]
    )
    expect(describeBlocks(result[0].blocks)).toEqual(['a', 'batch:b1'])
    expect(describeBlocks(result[1].blocks)).toEqual(['c', 'batch:b2'])
  })

  it('leaves the turns untouched when nothing was sent, as in any non-liaison chat', () => {
    const turns = [turn('t1', 0, [prose('a')])]
    expect(interleaveDecisionBatches(turns, 'ws-1', [], items)).toBe(turns)
    expect(
      interleaveDecisionBatches(turns, 'ws-1', [batchedDecision('d1', 'b1', null)], items)
    ).toBe(turns)
  })
})

describe('interleaveLiaisonSettlements', () => {
  const items = [journalItem('a', 10), journalItem('b', 30)]

  function settledBy(
    id: string,
    by: 'user' | 'liaison',
    offsetSeconds: number,
    overrides: Partial<Decision> = {}
  ): Decision {
    return {
      ...batchedDecision(id, null, null),
      state: 'settled',
      settlement: {
        by,
        optionId: null,
        text: 'yes',
        precedentId: null,
        reopened: false,
        at: at(offsetSeconds)
      },
      ...overrides
    }
  }

  it('places a quiet line at the settlement time even when no batch was ever sent', () => {
    const turns = [turn('t1', 0, [prose('a'), prose('b')])]
    const [result] = interleaveLiaisonSettlements(
      turns,
      'ws-1',
      [settledBy('d1', 'liaison', 20)],
      items
    )

    expect(describeBlocks(result.blocks)).toEqual(['a', 'settled:d1', 'b'])
    expect(result.blocks[1]).toEqual({
      type: 'workstream-settled-for-you',
      workstreamId: 'ws-1',
      decisionId: 'd1'
    })
  })

  it('keeps a withdrawn worker decision as a quiet line so it can read as withdrawn', () => {
    const withdrawn = settledBy('d1', 'liaison', 20, {
      retired: true,
      settlement: {
        by: 'liaison',
        optionId: null,
        text: 'Withdrawn: the worker resolved it',
        precedentId: null,
        reopened: false,
        at: at(20)
      }
    })

    expect(liaisonSettledDecisions([withdrawn]).map((decision) => decision.id)).toEqual(['d1'])
  })

  it('skips decisions you settled and ones still open', () => {
    const turns = [turn('t1', 0, [prose('a')])]
    const decisions = [
      settledBy('d1', 'user', 20),
      { ...settledBy('d2', 'liaison', 20), state: 'waiting-on-you' as const, settlement: null }
    ]

    expect(liaisonSettledDecisions(decisions)).toEqual([])
    expect(interleaveLiaisonSettlements(turns, 'ws-1', decisions, items)).toBe(turns)
  })

  it('orders settlements by time then decision number', () => {
    const later = settledBy('d1', 'liaison', 50, { number: 1 })
    const earlier = settledBy('d2', 'liaison', 40, { number: 2 })

    expect(liaisonSettledDecisions([later, earlier]).map((decision) => decision.id)).toEqual([
      'd2',
      'd1'
    ])
  })
})
