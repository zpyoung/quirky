import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type {
  ActivityEntry,
  OrchestratorState,
  Workstream
} from '../../../../shared/fork-workstreams/workstream-types'
import type { ChatBlock, ChatTurn } from '../chat/chat-turns'
import { workstreamOrchestratorNotice } from './use-workstream-orchestrator-notice'
import {
  interleaveWorkstreamActivity,
  workstreamForOrchestratorSession
} from './workstream-activity-interleave'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString()

function prose(itemId: string): ChatBlock {
  return { type: 'prose', itemId, text: itemId, streaming: false }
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
    recordRunning: false
  }
}

function entry(offsetSeconds: number, summary: string): ActivityEntry {
  return { at: at(offsetSeconds), kind: 'milestone', summary, subject: null }
}

function describeBlocks(blocks: readonly ChatBlock[]): string[] {
  return blocks.map((block) =>
    block.type === 'workstream-activity'
      ? `activity:${block.entry.summary}`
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
