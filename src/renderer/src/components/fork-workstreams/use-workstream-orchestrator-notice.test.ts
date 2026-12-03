import { describe, expect, it, vi } from 'vitest'
import type {
  OrchestratorState,
  Workstream
} from '../../../../shared/fork-workstreams/workstream-types'
import { workstreamOrchestratorNotice } from './use-workstream-orchestrator-notice'

vi.mock('@/store', () => ({ useAppStore: vi.fn() }))

function workstream(state: OrchestratorState, liaisonEnabled: boolean | undefined): Workstream {
  return {
    id: 'ws-1',
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'local',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled },
    home: { hostId: 'local', workspaceKey: 'folder:/tmp/ws', folderPath: '/tmp/ws' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch',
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

describe('workstreamOrchestratorNotice with the liaison', () => {
  it.each(['running', 'starting'] as const)(
    'shows the composer hint while the orchestrator is %s and the liaison is on',
    (state) => {
      expect(workstreamOrchestratorNotice(workstream(state, true))).toMatchObject({
        key: 'workstream-orchestrator-liaison-hint',
        kind: 'host',
        tone: 'muted',
        text: 'Message the orchestrator directly… (the liaison sees what you say here)'
      })
    }
  )

  it.each([false, undefined])('shows no hint when the liaison setting is %s', (enabled) => {
    expect(workstreamOrchestratorNotice(workstream('running', enabled))).toBeNull()
  })

  it('lets the restarting and stopped notices take priority over the hint', () => {
    expect(workstreamOrchestratorNotice(workstream('restarting', true))).toMatchObject({
      key: 'workstream-orchestrator-restarting'
    })
    expect(workstreamOrchestratorNotice(workstream('stopped', true))).toMatchObject({
      key: 'workstream-orchestrator-stopped'
    })
  })

  it('shows nothing for a chat that is no workstream orchestrator', () => {
    expect(workstreamOrchestratorNotice(null)).toBeNull()
  })
})
