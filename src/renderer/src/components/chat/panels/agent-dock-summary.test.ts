import { describe, expect, it } from 'vitest'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat-types'
import { dockSummary } from './agent-dock-summary'

function roster(...entries: NativeChatSubagentEntry[]): StructuredAgentSubagentRoster {
  return new Map(
    entries.map((entry) => [
      entry.id,
      {
        entry,
        rosterItemId: 'roster',
        rosterPosition: { sequence: 1, index: 0 },
        rosterRevision: 1
      }
    ])
  )
}

const NONE: ReadonlySet<string> = new Set()

describe('dockSummary', () => {
  it('keeps failures after the last child settles and clears only that failed run', () => {
    const failed: NativeChatSubagentEntry = {
      id: 'a',
      label: 'Explore',
      state: 'failed',
      settledAt: 150
    }
    const lost: NativeChatSubagentEntry = { id: 'b', label: 'Test', state: 'unverifiable' }
    const summary = dockSummary(roster(failed, lost), NONE, NONE)
    expect(summary?.visible).toBe(true)
    const dismissed = new Set(summary?.failures)
    expect(dockSummary(roster(failed, lost), NONE, dismissed)).toMatchObject({
      unavailable: 1,
      rows: [{ entry: { id: 'b', state: 'unverifiable' } }]
    })
    expect(dockSummary(roster(failed), NONE, dismissed)).toBeNull()
    expect(dockSummary(roster({ ...failed, settledAt: 200 }), NONE, dismissed)?.visible).toBe(true)
  })

  it('steps aside only while every running subagent is already visible', () => {
    const agents = roster(
      { id: 'a', label: 'A', state: 'working' },
      { id: 'b', label: 'B', state: 'working' },
      { id: 'c', label: 'C', state: 'completed' }
    )
    expect(dockSummary(agents, new Set(['a', 'b']), NONE)?.visible).toBe(false)
    expect(dockSummary(agents, new Set(['a']), NONE)).toMatchObject({
      visible: true,
      subagentCount: 2
    })
  })
})
