import { describe, expect, it } from 'vitest'
import { agentSessionBackgroundTasksEqual } from './agent-session-background-task-wire'
import type { NativeChatBlock } from './native-chat-types'
import {
  buildNativeChatTaskRoster,
  nativeChatBackgroundTaskReport,
  nativeChatTaskCardHeadlineEnglish,
  nativeChatTaskCardSummary,
  nativeChatTaskSightings,
  nativeChatTaskStrip,
  nativeChatTaskStripEnglish,
  type NativeChatTaskSighting
} from './native-chat-task-roster'

const agent = (
  id: string,
  turnKey: string,
  state: NativeChatTaskSighting['state'] = 'working'
): NativeChatTaskSighting => ({ id, kind: 'agent', label: id, state, turnKey })

const states = (roster: ReturnType<typeof buildNativeChatTaskRoster>) =>
  Object.fromEntries([...roster.tasks].map(([id, task]) => [id, task.state]))

describe('buildNativeChatTaskRoster', () => {
  it('draws one card per owning turn, at the turn that first named each task', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [
        agent('T1', 'turn-1'),
        agent('T2', 'turn-1'),
        agent('T1', 'turn-2', 'done'),
        agent('T3', 'turn-2'),
        agent('T4', 'turn-1')
      ]
    })
    expect([...roster.cards.values()].map((card) => [card.turnKey, card.taskIds])).toEqual([
      ['turn-1', ['T1', 'T2', 'T4']],
      ['turn-2', ['T3']]
    ])
    expect(roster.tasks.get('T1')?.state).toBe('done')
  })

  it('keeps a card key from its first task as later tasks join', () => {
    const first = buildNativeChatTaskRoster({ sightings: [agent('T1', 'turn-1')] })
    const joined = buildNativeChatTaskRoster({
      sightings: [agent('T1', 'turn-1'), agent('T2', 'turn-1')]
    })
    expect(joined.cards.get('turn-1')?.key).toBe(first.cards.get('turn-1')?.key)
  })

  it('reads the live roster while it holds a task and the journal once it clears', () => {
    const sightings = [agent('T1', 'turn-1', 'working'), agent('T2', 'turn-1', 'done')]
    const live = buildNativeChatTaskRoster({
      sightings,
      live: [{ id: 'T1', kind: 'agent', label: '', state: 'failed' }]
    })
    expect(states(live)).toEqual({ T1: 'failed', T2: 'done' })
    expect(live.tasks.get('T1')?.label).toBe('T1')
    const cleared = buildNativeChatTaskRoster({
      sightings: [agent('T1', 'turn-1', 'done'), agent('T2', 'turn-1', 'done')]
    })
    expect(states(cleared)).toEqual({ T1: 'done', T2: 'done' })
  })

  it('counts a task waiting on the owner once in the running total and once as needing you', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [
        agent('T1', 'turn-1', 'done'),
        agent('T2', 'turn-1'),
        agent('T3', 'turn-1'),
        agent('T4', 'turn-1'),
        agent('T5', 'turn-1')
      ],
      prompts: [
        { promptId: 'approval-1', taskId: 'T3' },
        { promptId: 'approval-2', taskId: 'T3' }
      ]
    })
    expect(roster.tasks.get('T3')).toMatchObject({ state: 'needs-you', promptId: 'approval-1' })
    expect(nativeChatTaskStrip(roster)).toMatchObject({ running: 4, needsYou: 1 })
    const card = roster.cards.get('turn-1')!
    expect(nativeChatTaskCardHeadlineEnglish(nativeChatTaskCardSummary(roster, card))).toBe(
      '1 of 5 done · 1 needs you'
    )
  })

  it('never lets an open prompt reopen a finished task', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [agent('T1', 'turn-1', 'done')],
      prompts: [{ promptId: 'approval-1', taskId: 'T1' }]
    })
    expect(roster.tasks.get('T1')).toEqual({ id: 'T1', kind: 'agent', label: 'T1', state: 'done' })
  })

  it('removes the strip when the last task finishes and keeps the card with final states', () => {
    const sightings = [agent('T1', 'turn-1', 'done'), agent('T2', 'turn-1', 'working')]
    expect(nativeChatTaskStrip(buildNativeChatTaskRoster({ sightings }))?.running).toBe(1)
    const finished = buildNativeChatTaskRoster({
      sightings: [...sightings, agent('T2', 'turn-1', 'failed')]
    })
    expect(nativeChatTaskStrip(finished)).toBeNull()
    expect(finished.cards.get('turn-1')?.taskIds).toEqual(['T1', 'T2'])
    expect(states(finished)).toEqual({ T1: 'done', T2: 'failed' })
  })

  it('says merged only when the task source confirms it', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [agent('T1', 'turn-1', 'done'), agent('T2', 'turn-1', 'merged')],
      live: [{ id: 'T3', kind: 'agent', label: 'T3', state: 'done', merged: true }]
    })
    expect(states(roster)).toEqual({ T1: 'done', T2: 'done', T3: 'merged' })
  })

  it('reads a confirmed merge from a sighting, and never from completion or a label', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [
        { ...agent('T1', 'turn-1', 'done'), label: 'merged branch' },
        { ...agent('T2', 'turn-1', 'done'), merged: true }
      ]
    })
    expect(states(roster)).toEqual({ T1: 'done', T2: 'merged' })
  })

  it('keeps a confirmed merge on a later ordinary completion, and drops it on a new run', () => {
    const kept = buildNativeChatTaskRoster({
      sightings: [{ ...agent('T1', 'turn-1', 'done'), merged: true }, agent('T1', 'turn-1', 'done')]
    })
    expect(states(kept)).toEqual({ T1: 'merged' })

    const liveKept = buildNativeChatTaskRoster({
      sightings: [{ ...agent('T1', 'turn-1', 'done'), merged: true }],
      live: [{ id: 'T1', kind: 'agent', label: 'T1', state: 'done' }]
    })
    expect(states(liveKept)).toEqual({ T1: 'merged' })

    const retried = buildNativeChatTaskRoster({
      sightings: [
        { ...agent('T1', 'turn-1', 'done'), merged: true },
        agent('T1', 'turn-1', 'working'),
        agent('T1', 'turn-1', 'done')
      ]
    })
    expect(states(retried)).toEqual({ T1: 'done' })
    expect(retried.tasks.get('T1')?.merged).toBeUndefined()
  })

  it('keeps a merge confirmed while working through ordinary completion', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [
        { ...agent('T1', 'turn-1', 'working'), merged: true },
        agent('T1', 'turn-1', 'working'),
        agent('T1', 'turn-1', 'done')
      ]
    })
    expect(states(roster)).toEqual({ T1: 'merged' })
  })

  it('does not transfer a merge to a sibling or from an unchecked field', () => {
    const unchecked = { ...agent('T2', 'turn-1', 'done'), merged: 'yes' }
    const roster = buildNativeChatTaskRoster({
      sightings: [
        { ...agent('T1', 'turn-1', 'done'), merged: true },
        unchecked as unknown as NativeChatTaskSighting,
        agent('T3', 'turn-1', 'done')
      ]
    })
    expect(states(roster)).toEqual({ T1: 'merged', T2: 'done', T3: 'done' })
  })

  it('counts live tasks no loaded row names in the strip without a card', () => {
    const roster = buildNativeChatTaskRoster({
      sightings: [],
      live: [{ id: 'bg-1', kind: 'task', label: 'pnpm dev', state: 'working' }]
    })
    expect(roster.cards.size).toBe(0)
    expect(nativeChatTaskStrip(roster)?.runningTasks.map((task) => task.id)).toEqual(['bg-1'])
  })
})

describe('needs-you copy', () => {
  const summary = (needsYou: number) => ({
    total: 3,
    finished: 1,
    merged: 0,
    running: 2,
    needsYou,
    failed: 0
  })
  const strip = (needsYou: number) => ({ running: 2, needsYou, runningTasks: [] })

  it('says needs you for one, need you for many, and nothing for none, in card and strip', () => {
    expect(nativeChatTaskCardHeadlineEnglish(summary(0))).toBe('1 of 3 done')
    expect(nativeChatTaskCardHeadlineEnglish(summary(1))).toBe('1 of 3 done · 1 needs you')
    expect(nativeChatTaskCardHeadlineEnglish(summary(2))).toBe('1 of 3 done · 2 need you')
    expect(nativeChatTaskStripEnglish(strip(0)).needsYou).toBeNull()
    expect(nativeChatTaskStripEnglish(strip(1)).needsYou).toBe('1 needs you')
    expect(nativeChatTaskStripEnglish(strip(2)).needsYou).toBe('2 need you')
  })
})

describe('background-task wire merge equality', () => {
  it('treats a confirmed merge as a change worth publishing, and its absence as no claim', () => {
    const task = { id: 'bg-1', kind: 'command' as const, state: 'done' as const }
    expect(agentSessionBackgroundTasksEqual([task], [{ ...task, merged: true }])).toBe(false)
    expect(
      agentSessionBackgroundTasksEqual([{ ...task, merged: true }], [{ ...task, merged: true }])
    ).toBe(true)
    expect(agentSessionBackgroundTasksEqual([task], [{ ...task }])).toBe(true)
  })
})

describe('nativeChatBackgroundTaskReport', () => {
  it('carries only the exact host-confirmed merge flag of that task', () => {
    const base = { id: 'bg-1', kind: 'command' as const, state: 'done' as const }
    expect(nativeChatBackgroundTaskReport({ ...base, merged: true }).merged).toBe(true)
    expect(nativeChatBackgroundTaskReport(base).merged).toBeUndefined()
    expect(
      nativeChatBackgroundTaskReport({ ...base, merged: 'yes' as unknown as boolean }).merged
    ).toBeUndefined()
    expect(nativeChatBackgroundTaskReport({ ...base, id: 'bg-2' }).merged).toBeUndefined()
  })
})

describe('nativeChatTaskSightings', () => {
  it('reads subagents and background tasks, with the call that started each task', () => {
    const sightings = nativeChatTaskSightings(
      [
        { type: 'text', text: 'Started background command "pnpm dev"' },
        {
          type: 'background-task',
          taskId: 'bg-1',
          kind: 'command',
          label: 'pnpm dev',
          state: 'waiting',
          parentToolUseId: 'call-7'
        },
        {
          type: 'subagent-group',
          groupId: 'group-1',
          agents: [{ id: 'T1', label: 'contracts', state: 'completed' }]
        }
      ],
      'turn-1'
    )
    expect(sightings).toEqual([
      {
        id: 'bg-1',
        kind: 'task',
        taskKind: 'command',
        label: 'pnpm dev',
        state: 'needs-you',
        turnKey: 'turn-1',
        spawnCallId: 'call-7'
      },
      { id: 'T1', kind: 'agent', label: 'contracts', state: 'done', turnKey: 'turn-1' }
    ])
    expect(buildNativeChatTaskRoster({ sightings }).spawnCallIds).toEqual(new Set(['call-7']))
  })

  it('reads a checked merged stamp from a row and rejects an unchecked one', () => {
    const unchecked = {
      type: 'subagent-group',
      groupId: 'group-2',
      agents: [{ id: 'T2', label: 'unchecked', state: 'completed', merged: 'yes' }]
    }
    const sightings = nativeChatTaskSightings(
      [
        {
          type: 'subagent-group',
          groupId: 'group-1',
          agents: [{ id: 'T1', label: 'checked', state: 'completed', merged: true }]
        },
        unchecked as unknown as NativeChatBlock
      ],
      'turn-1'
    )
    expect(sightings.map((sighting) => [sighting.id, sighting.merged])).toEqual([
      ['T1', true],
      ['T2', undefined]
    ])
  })

  it("names a subagent's run as the call that started it, so that call draws only on the card", () => {
    const sightings = nativeChatTaskSightings(
      [
        {
          type: 'subagent',
          id: 'T3',
          label: 'Build T3',
          state: 'working',
          groupId: 'turn-1',
          run: 'toolu_spawn_3'
        }
      ],
      'turn-1'
    )
    expect(sightings).toEqual([
      {
        id: 'T3',
        kind: 'agent',
        label: 'Build T3',
        state: 'working',
        turnKey: 'turn-1',
        spawnCallId: 'toolu_spawn_3'
      }
    ])
    expect(buildNativeChatTaskRoster({ sightings }).spawnCallIds).toEqual(
      new Set(['toolu_spawn_3'])
    )
  })
})
