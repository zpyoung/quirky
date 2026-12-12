import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  mobileNativeChatLiveTaskReports,
  mobileNativeChatTaskPlacement,
  mobileNativeChatRunProducerLabel,
  mobileNativeChatTaskStrip,
  mobileNativeChatWithoutTaskSpawnCalls
} from './mobile-native-chat-task-roster'

const roster = (
  id: string,
  agents: { id: string; state: 'working' | 'completed' | 'failed'; merged?: boolean }[]
): NativeChatMessage => ({
  id,
  role: 'assistant',
  blocks: [
    { type: 'text', text: `Kicked off ${agents.length} subagents` },
    {
      type: 'subagent-group',
      groupId: `group-${id}`,
      agents: agents.map((agent) => ({ ...agent, label: agent.id }))
    }
  ],
  timestamp: null,
  source: 'transcript'
})

const task = (id: string, state: 'working' | 'waiting' | 'done'): NativeChatMessage => {
  const sentence =
    state === 'done' ? `Background command "${id}" finished` : `Started background command "${id}"`
  return {
    id: `row-${id}-${state}`,
    role: 'system',
    blocks: [
      { type: 'text', text: sentence },
      { type: 'background-task', taskId: id, kind: 'command', label: id, state }
    ],
    timestamp: null,
    source: 'transcript'
  }
}

const reply = (id: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  blocks: [{ type: 'text', text: 'Progress so far.' }],
  timestamp: null,
  source: 'transcript'
})

describe('mobileNativeChatTaskPlacement', () => {
  it('puts each turn card on the first row naming its tasks and hides rows only it lists (SC-12)', () => {
    const rows = [
      roster('spawn', [
        { id: 'T1', state: 'working' },
        { id: 'T2', state: 'working' }
      ]),
      task('pnpm dev', 'working'),
      reply('a1'),
      roster('later', [
        { id: 'T1', state: 'completed' },
        { id: 'T2', state: 'working' }
      ]),
      task('pnpm dev', 'done')
    ]
    const placement = mobileNativeChatTaskPlacement({
      rows,
      turnKeys: ['turn-1', 'turn-1', 'turn-1', 'turn-2', 'turn-2'],
      prompts: [{ promptId: 'approval-1', taskId: 'T2' }]
    })
    expect([...placement.cards].map(([row, card]) => [row, card.taskIds])).toEqual([
      ['spawn', ['T1', 'T2', 'pnpm dev']]
    ])
    expect([...placement.hidden]).toEqual(['row-pnpm dev-working', 'later', 'row-pnpm dev-done'])
    expect(
      Object.fromEntries([...placement.roster.tasks].map(([id, row]) => [id, row.state]))
    ).toEqual({ T1: 'done', T2: 'needs-you', 'pnpm dev': 'done' })
  })

  it('counts the strip from the same roster and drops it once nothing runs', () => {
    const live = mobileNativeChatLiveTaskReports({
      tasks: [{ id: 'watch', kind: 'monitor', description: 'tail logs', state: 'waiting' }],
      settledTasks: []
    })
    const messages = [roster('spawn', [{ id: 'T1', state: 'working' }])]
    expect(mobileNativeChatTaskStrip({ messages, live, prompts: [] })).toMatchObject({
      running: 2,
      needsYou: 1
    })
    expect(
      mobileNativeChatTaskStrip({
        messages: [roster('spawn', [{ id: 'T1', state: 'completed' }])],
        live: [],
        prompts: []
      })
    ).toBeNull()
  })

  it('shows a confirmed merge for the exact subagent only, kept on an ordinary completion', () => {
    const placement = mobileNativeChatTaskPlacement({
      rows: [
        roster('spawn', [
          { id: 'T1', state: 'completed', merged: true },
          { id: 'T2', state: 'completed' }
        ]),
        roster('later', [
          { id: 'T1', state: 'completed' },
          { id: 'T2', state: 'completed' }
        ])
      ],
      turnKeys: ['turn-1', 'turn-1']
    })
    expect(placement.roster.tasks.get('T1')?.state).toBe('merged')
    expect(placement.roster.tasks.get('T2')?.state).toBe('done')
  })

  it('drops a merge when the same subagent runs again, and rejects unchecked live values', () => {
    const placement = mobileNativeChatTaskPlacement({
      rows: [
        roster('done', [{ id: 'T1', state: 'completed', merged: true }]),
        roster('again', [{ id: 'T1', state: 'working' }]),
        roster('redone', [{ id: 'T1', state: 'completed' }])
      ],
      turnKeys: ['turn-1', 'turn-1', 'turn-1']
    })
    expect(placement.roster.tasks.get('T1')?.state).toBe('done')

    const live = mobileNativeChatLiveTaskReports({
      tasks: [],
      settledTasks: [
        { id: 'bg-1', kind: 'command', state: 'done', merged: 'yes' as unknown as boolean }
      ]
    })
    expect(live[0]?.merged).toBeUndefined()

    const confirmed = mobileNativeChatLiveTaskReports({
      tasks: [],
      settledTasks: [
        { id: 'bg-1', kind: 'command', state: 'done', merged: true },
        { id: 'bg-2', kind: 'command', state: 'done' }
      ]
    })
    expect(confirmed.map((report) => [report.id, report.merged])).toEqual([
      ['bg-1', true],
      ['bg-2', undefined]
    ])
  })
})

describe('mobileNativeChatWithoutTaskSpawnCalls', () => {
  const row = (id: string, blocks: NativeChatMessage['blocks']): NativeChatMessage => ({
    id,
    role: 'assistant',
    blocks,
    timestamp: null,
    source: 'transcript'
  })

  it("drops a subagent's spawn call and its result, which its card row stands for", () => {
    const spawnCall = row('c1', [
      { type: 'tool-call', name: 'Agent', input: {}, callId: 'toolu_t3' },
      { type: 'tool-result', output: 'Build T3 finished', callId: 'toolu_t3' }
    ])
    const read = row('c2', [
      { type: 'tool-call', name: 'Read', input: {}, callId: 'toolu_read' },
      { type: 'tool-result', output: 'ok', callId: 'toolu_read' }
    ])
    const subagent = row('s1', [
      {
        type: 'subagent',
        id: 'T3',
        label: 'Build T3',
        state: 'working',
        groupId: 'turn-1',
        run: 'toolu_t3'
      }
    ])
    expect(
      mobileNativeChatWithoutTaskSpawnCalls([spawnCall, read], [spawnCall, read, subagent])
    ).toEqual([read])
  })

  it('drops a spawn call only in the turn whose task row names it', () => {
    const user = (id: string): NativeChatMessage => ({ ...row(id, []), role: 'user' })
    const spawnCall = row('c1', [{ type: 'tool-call', name: 'Agent', input: {}, callId: 'call_0' }])
    const subagent = row('s1', [
      { type: 'subagent', id: 'T1', label: 'T1', state: 'working', groupId: 'g1', run: 'call_0' }
    ])
    // a later turn's provider numbers its calls from zero again
    const reused = row('c2', [{ type: 'tool-call', name: 'Read', input: {}, callId: 'call_0' }])
    const positional = [user('u1'), spawnCall, subagent, user('u2'), reused]
    expect(mobileNativeChatWithoutTaskSpawnCalls(positional).map((message) => message.id)).toEqual([
      'u1',
      's1',
      'u2',
      'c2'
    ])
    const stated = new Map([
      ['c1', 'turn-1'],
      ['s1', 'turn-1'],
      ['c2', 'turn-2']
    ])
    expect(
      mobileNativeChatWithoutTaskSpawnCalls([spawnCall, subagent, reused], undefined, stated).map(
        (message) => message.id
      )
    ).toEqual(['s1', 'c2'])
  })
})

describe('mobileNativeChatRunProducerLabel', () => {
  it("names a subagent's run by its task row, and leaves the main agent's run unnamed", () => {
    const placement = mobileNativeChatTaskPlacement({
      rows: [roster('r1', [{ id: 'T3', state: 'working' }])],
      turnKeys: ['turn-1']
    })
    const row = (agentId?: string): NativeChatMessage => ({
      id: 'p1',
      role: 'assistant',
      blocks: [],
      timestamp: null,
      source: 'transcript',
      ...(agentId === undefined ? {} : { agentId })
    })
    expect(mobileNativeChatRunProducerLabel(placement.roster, [row('T3')])).toBe('T3')
    expect(mobileNativeChatRunProducerLabel(placement.roster, [row('unknown')])).toBe('Subagent')
    expect(mobileNativeChatRunProducerLabel(placement.roster, [row()])).toBeUndefined()
  })
})
