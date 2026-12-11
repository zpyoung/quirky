import { describe, expect, it } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { escalationRequestId } from './workstream-escalation'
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

type OpenAsk = {
  askId: string
  paneKey: string | null
  requestId: string
  callerSessionId?: string
  worktreeId?: string | null
}

function rollupOf(
  rows: RollupAgentRow[],
  escalated: string[] = [],
  asks: OpenAsk[] = [],
  target: Workstream = workstream()
) {
  return createWorkstreamRollupPort({
    readAgentRows: () => rows,
    openEscalationWorkerSessionIds: () => escalated,
    readOpenAsks: () => asks
  })(target)
}

const NO_QUESTIONS = { decisions: 0, liaison: 0, orchestrator: 0, escalations: 0 }

describe('createWorkstreamRollupPort', () => {
  it('counts a blocked member session as needs-you', () => {
    expect(
      rollupOf([
        { paneKey: paneOf('worker_ui'), workspaceId: 'wt-ui', phase: 'needs-you' },
        { paneKey: paneOf('worker_calc'), workspaceId: 'worktree:wt-ui', phase: 'working' }
      ])
    ).toEqual({ needsYou: 1, working: 1, done: 0, questions: NO_QUESTIONS })
  })

  it('counts a pending escalation once, even when its worker is also blocked', () => {
    expect(
      rollupOf(
        [{ paneKey: paneOf('worker_ui'), workspaceId: 'wt-ui', phase: 'needs-you' }],
        ['worker_ui']
      )
    ).toEqual({ needsYou: 1, working: 0, done: 0, questions: NO_QUESTIONS })
  })

  it('counts an escalation whose worker has no status row', () => {
    expect(rollupOf([], ['worker_gone'])).toEqual({
      needsYou: 1,
      working: 0,
      done: 0,
      questions: NO_QUESTIONS
    })
  })

  it('counts no orchestrator, earlier orchestrator session or outside pane as a worker', () => {
    expect(
      rollupOf([
        { paneKey: paneOf(ORCHESTRATOR), workspaceId: 'folder:home1', phase: 'needs-you' },
        { paneKey: paneOf('stranger'), workspaceId: 'wt-elsewhere', phase: 'working' },
        { paneKey: paneOf('helper'), workspaceId: 'folder:home1', phase: 'done' }
      ])
    ).toEqual({
      needsYou: 0,
      working: 0,
      done: 0,
      questions: { ...NO_QUESTIONS, orchestrator: 1 }
    })
  })

  describe('questions', () => {
    const orchestratorPane = paneOf(ORCHESTRATOR)

    it('counts the orchestrator own ask under orchestrator', () => {
      const asks = [{ askId: 'a1', paneKey: orchestratorPane, requestId: 'req_1' }]
      expect(rollupOf([], [], asks).questions).toEqual({ ...NO_QUESTIONS, orchestrator: 1 })
    })

    it('counts a global ask from the current orchestrator, not its predecessor', () => {
      const asks = [
        {
          askId: 'a1',
          paneKey: null,
          requestId: 'req_1',
          callerSessionId: ORCHESTRATOR,
          worktreeId: 'folder:home1'
        },
        {
          askId: 'a2',
          paneKey: null,
          requestId: 'req_2',
          callerSessionId: 'previous-orchestrator',
          worktreeId: 'folder:home1'
        }
      ]
      expect(rollupOf([], [], asks).questions).toEqual({ ...NO_QUESTIONS, orchestrator: 1 })
    })

    it('counts an escalation ask under escalations and leaves needsYou as before', () => {
      const asks = [
        {
          askId: 'a1',
          paneKey: orchestratorPane,
          requestId: escalationRequestId('ws1', 'worker_ui', 'r1')
        }
      ]
      expect(rollupOf([], ['worker_ui'], asks)).toEqual({
        needsYou: 1,
        working: 0,
        done: 0,
        questions: { ...NO_QUESTIONS, escalations: 1 }
      })
    })

    it('leaves out an ask that belongs to a decision', () => {
      const withDecision: Workstream = {
        ...workstream(),
        decisions: [
          {
            id: 'dec_1',
            number: 1,
            question: 'Which tax table?',
            options: [],
            presented: null,
            refs: { todoIds: [], workerSessionIds: [] },
            floor: null,
            source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
            state: 'waiting-on-you',
            askId: 'a1',
            batchId: null,
            sentAt: null,
            settlement: null,
            history: [],
            retired: false,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      }
      const asks = [{ askId: 'a1', paneKey: orchestratorPane, requestId: 'req_1' }]
      expect(rollupOf([], [], asks, withDecision).questions).toEqual({
        ...NO_QUESTIONS,
        decisions: 1
      })
    })

    it('counts an ask on the liaison pane under liaison', () => {
      const withLiaison: Workstream = {
        ...workstream(),
        liaison: {
          agent: 'claude',
          model: null,
          agentSessionId: 'liaison_1',
          providerSessionId: null,
          runId: 'run1',
          state: 'running',
          restarts: []
        }
      }
      const asks = [{ askId: 'a1', paneKey: paneOf('liaison_1'), requestId: 'req_1' }]
      expect(rollupOf([], [], asks, withLiaison).questions).toEqual({
        ...NO_QUESTIONS,
        liaison: 1
      })
    })
  })

  it('counts a blocked orchestrator chat as a question without raising needsYou', () => {
    expect(
      rollupOf([{ paneKey: paneOf(ORCHESTRATOR), workspaceId: 'home1', phase: 'needs-you' }])
    ).toEqual({
      needsYou: 0,
      working: 0,
      done: 0,
      questions: { ...NO_QUESTIONS, orchestrator: 1 }
    })
  })

  it('counts a blocked liaison chat as a liaison question', () => {
    const base = workstream()
    const withLiaison: Workstream = {
      ...base,
      liaison: {
        agent: 'claude',
        model: null,
        agentSessionId: 'liaison_1',
        providerSessionId: null,
        runId: 'run1',
        state: 'running',
        restarts: []
      }
    }
    expect(
      rollupOf(
        [{ paneKey: paneOf('liaison_1'), workspaceId: 'home1', phase: 'needs-you' }],
        [],
        [],
        withLiaison
      ).questions
    ).toEqual({ ...NO_QUESTIONS, liaison: 1 })
  })
})
