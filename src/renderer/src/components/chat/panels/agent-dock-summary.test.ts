import { describe, expect, it } from 'vitest'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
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
const worker: WorkstreamMemberSession = {
  sessionId: 'reviewer',
  paneKey: 'worker-pane',
  workspaceKey: 'folder:project',
  hostId: 'runtime:pair',
  label: 'Review parser',
  agent: 'codex',
  phase: 'needs-you'
}

describe('dockSummary', () => {
  it('lists delegated sessions separately from provider subagents, with attention first', () => {
    const agents = roster({ id: 'reviewer', state: 'working', label: 'Lint' })
    const summary = dockSummary(agents, [worker], new Set(['reviewer']), NONE)
    expect(summary).toMatchObject({ workerCount: 1, subagentCount: 1, attention: 1, visible: true })
    expect(summary?.rows).toMatchObject([
      { kind: 'worker', worker: { hostId: 'runtime:pair', label: 'Review parser' } },
      { kind: 'subagent', entry: { label: 'Lint' } }
    ])
  })

  it('keeps failures after the last child settles and clears only that failed run', () => {
    const failed: NativeChatSubagentEntry = {
      id: 'a',
      label: 'Explore',
      state: 'failed',
      settledAt: 150
    }
    const lost: NativeChatSubagentEntry = { id: 'b', label: 'Test', state: 'unverifiable' }
    const summary = dockSummary(roster(failed, lost), [], NONE, NONE)
    expect(summary?.visible).toBe(true)
    const dismissed = new Set(summary?.failures)
    expect(dockSummary(roster(failed, lost), [], NONE, dismissed)).toMatchObject({
      unavailable: 1,
      rows: [{ entry: { id: 'b', state: 'unverifiable' } }]
    })
    expect(dockSummary(roster(failed), [], NONE, dismissed)).toBeNull()
    expect(dockSummary(roster({ ...failed, settledAt: 200 }), [], NONE, dismissed)?.visible).toBe(
      true
    )
  })

  it('steps aside only while every running subagent is already visible', () => {
    const agents = roster(
      { id: 'a', label: 'A', state: 'working' },
      { id: 'b', label: 'B', state: 'working' },
      { id: 'c', label: 'C', state: 'completed' }
    )
    expect(dockSummary(agents, [], new Set(['a', 'b']), NONE)?.visible).toBe(false)
    expect(dockSummary(agents, [], new Set(['a']), NONE)).toMatchObject({
      visible: true,
      subagentCount: 2
    })
  })

  it('leaves a running subagent the tasks strip lists to the strip alone', () => {
    const agents = roster(
      { id: 'a', label: 'A', state: 'working' },
      { id: 'b', label: 'B', state: 'failed', settledAt: 150 }
    )
    expect(dockSummary(roster(agents.get('a')!.entry), [], NONE, NONE, new Set(['a']))).toBeNull()
    expect(dockSummary(agents, [worker], NONE, NONE, new Set(['a']))?.rows).toMatchObject([
      { kind: 'worker' },
      { kind: 'subagent', entry: { id: 'b' } }
    ])
  })
})
