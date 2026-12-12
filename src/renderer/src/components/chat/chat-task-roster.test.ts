import { describe, expect, it } from 'vitest'
import type { StructuredAgentSubagentRoster } from '../../../../shared/structured-agent-session-subagent-roster'
import { chatTaskRoster } from './chat-task-roster'

const named = (id: string, merged?: boolean) => ({
  entry: {
    id,
    label: id,
    state: 'completed' as const,
    ...(merged === undefined ? {} : { merged })
  },
  rosterItemId: `roster-${id}`,
  rosterPosition: { sequence: 1, index: 0 },
  rosterRevision: 1
})

const rosterWith = (subagents: StructuredAgentSubagentRoster) =>
  chatTaskRoster({
    turns: [],
    subagents,
    backgroundTasks: { tasks: [], settledTasks: [] },
    prompts: []
  })

describe('chatTaskRoster live subagents', () => {
  it('forwards a confirmed merge for the exact subagent only', () => {
    const roster = rosterWith(
      new Map([
        ['a', named('a', true)],
        ['b', named('b')]
      ])
    )
    expect(roster.tasks.get('a')?.state).toBe('merged')
    expect(roster.tasks.get('b')?.state).toBe('done')
    expect(roster.tasks.get('b')?.merged).toBeUndefined()
  })

  it('rejects an unchecked merged value from the live roster', () => {
    const roster = rosterWith(new Map([['a', named('a', 'yes' as unknown as boolean)]]))
    expect(roster.tasks.get('a')?.state).toBe('done')
    expect(roster.tasks.get('a')?.merged).toBeUndefined()
  })
})
