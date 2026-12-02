import { describe, expect, it } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { createWorkstreamRollupPort, type RollupAgentRow } from './workstream-rollup-port'

const ORCHESTRATOR = 'claude_orchestrator_1'

function paneOf(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}

function workstream(): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/acme-412',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:home1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: ORCHESTRATOR,
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [
      {
        hostId: 'local',
        workspaceKey: 'worktree:wt-ui',
        ownership: 'owned',
        repoIdentity: null,
        branch: null,
        addedAt: '2026-12-01T00:00:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [],
    activity: []
  }
}

function rollupOf(rows: RollupAgentRow[], escalated: string[] = []) {
  return createWorkstreamRollupPort({
    readAgentRows: () => rows,
    openEscalationWorkerSessionIds: () => escalated
  })(workstream())
}

describe('createWorkstreamRollupPort', () => {
  it('counts a blocked member session as needs-you', () => {
    expect(
      rollupOf([
        { paneKey: paneOf('worker_ui'), workspaceId: 'wt-ui', phase: 'needs-you' },
        { paneKey: paneOf('worker_calc'), workspaceId: 'worktree:wt-ui', phase: 'working' }
      ])
    ).toEqual({ needsYou: 1, working: 1, done: 0 })
  })

  it('counts a pending escalation once, even when its worker is also blocked', () => {
    expect(
      rollupOf(
        [{ paneKey: paneOf('worker_ui'), workspaceId: 'wt-ui', phase: 'needs-you' }],
        ['worker_ui']
      )
    ).toEqual({ needsYou: 1, working: 0, done: 0 })
  })

  it('counts an escalation whose worker has no status row', () => {
    expect(rollupOf([], ['worker_gone'])).toEqual({ needsYou: 1, working: 0, done: 0 })
  })

  it('ignores the orchestrator, earlier orchestrator sessions in the home, and panes outside the members', () => {
    expect(
      rollupOf([
        { paneKey: paneOf(ORCHESTRATOR), workspaceId: 'folder:home1', phase: 'needs-you' },
        { paneKey: paneOf('stranger'), workspaceId: 'wt-elsewhere', phase: 'working' },
        { paneKey: paneOf('helper'), workspaceId: 'folder:home1', phase: 'done' }
      ])
    ).toEqual({ needsYou: 0, working: 0, done: 0 })
  })
})
