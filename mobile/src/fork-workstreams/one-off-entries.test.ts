import { describe, expect, it } from 'vitest'
import { buildOneOffRowSummaries, oneOffRowKey, splitOneOffEntries } from './one-off-entries'
import type { WorkstreamEntry } from './use-workstreams'

function entry(id: string, oneOff: boolean): WorkstreamEntry {
  return {
    summary: {
      id,
      name: id,
      tracker: null,
      archivedAt: null,
      rollup: { needsYou: 0, working: 0, done: 0 },
      liveWorkerCount: 0,
      home: { hostId: 'local', workspaceKey: 'worktree:wt-1', folderPath: '/tmp/wt-1' },
      orchestrator: { agentSessionId: null, state: 'running' },
      oneOff: oneOff
        ? {
            workspaceKey: 'worktree:wt-1',
            hostId: 'local',
            workspaceLabel: 'feature',
            goal: '',
            startedBy: { kind: 'user' },
            startedAt: '2026-12-10T00:00:00.000Z',
            outcome: null,
            prUrl: null
          }
        : null
    },
    members: [],
    todos: [],
    decisions: [],
    rules: [],
    liaison: null,
    liaisonEnabled: false,
    liaisonCapable: false,
    liaisonSummaries: [],
    liaisonSummarySeenVersion: 0,
    lastOrchestratorReportAt: null,
    orchestratorSessionId: null,
    orchestratorAgent: null,
    liaisonSummaryCapable: false,
    pipelineRun: null
  }
}

describe('splitOneOffEntries', () => {
  it('keeps one-offs out of the workstreams and in their own list', () => {
    const plain = entry('ws-plain', false)
    const run = entry('ws-run', true)
    const { workstreams, oneOffs } = splitOneOffEntries([plain, run])
    expect(workstreams).toEqual([plain])
    expect(oneOffs).toEqual([run])
  })

  it('treats a missing oneOff field as an ordinary workstream', () => {
    const plain = entry('ws-plain', false)
    delete plain.summary.oneOff
    expect(splitOneOffEntries([plain]).workstreams).toEqual([plain])
  })
})

describe('buildOneOffRowSummaries', () => {
  it('has nothing to show for a run whose pipeline has not been read', () => {
    expect(buildOneOffRowSummaries([entry('ws-run', true)]).size).toBe(0)
  })

  it('keys a row by host and workspace', () => {
    expect(oneOffRowKey('local', 'worktree:wt-1')).not.toBe(oneOffRowKey('ssh', 'worktree:wt-1'))
  })
})
