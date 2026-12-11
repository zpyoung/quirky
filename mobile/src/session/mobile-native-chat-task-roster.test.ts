import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import {
  mobileNativeChatLiveTaskReports,
  mobileNativeChatTaskPlacement,
  mobileNativeChatTaskStrip
} from './mobile-native-chat-task-roster'

const roster = (
  id: string,
  agents: { id: string; state: 'working' | 'completed' | 'failed' }[]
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
})
