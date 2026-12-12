import { describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineStage,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { MONITOR_POLL_MS, PipelineMonitor, type ObservedStageSession } from './pipeline-monitor'
import { createEmptyStageState } from './pipeline-stage-helpers'
import { newTaskGraphState, newTaskRecord } from './task-graph-model'
import type { WorkstreamSignal } from './workstream-service-ports'

const MEMBER_API: WorkspaceKey = 'worktree:wt-api'

function makeStage(): PipelineStage {
  return {
    id: 'implement',
    name: 'Implement',
    skill: null,
    prompt: 'Implement',
    interactive: true,
    kind: 'task-graph',
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS }
  }
}

function makeBinding(sessionId: string): StageSessionBinding {
  return {
    sessionId,
    role: 'work',
    memberKey: MEMBER_API,
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: 'claude-sonnet-4-5',
    family: 'claude',
    castReason: 'default',
    round: null,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: '2026-12-07T10:00:00.000Z',
    endedAt: null
  }
}

function createHarness() {
  let clock = Date.parse('2026-12-07T10:00:00.000Z')
  const stage = makeStage()
  const stageState = createEmptyStageState(stage.id)
  stageState.status = 'open'
  stageState.sessions = [makeBinding('sess_scoped'), makeBinding('sess_plain')]
  stageState.taskGraph = {
    ...newTaskGraphState(),
    records: { A: { ...newTaskRecord(), status: 'running', sessionId: 'sess_scoped' } }
  }

  const record: Workstream = {
    id: 'ws_1',
    schemaVersion: 1,
    name: 'QRK-91',
    slug: 'qrk-91',
    ownerHostId: 'local',
    createdAt: '2026-12-07T09:50:00.000Z',
    updatedAt: '2026-12-07T09:50:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { workerCap: 4, defaultWorkerAgent: 'claude', liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home_1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run_1',
    members: [],
    todos: [],
    activity: [],
    decisions: [],
    rules: [],
    pipelineRun: {
      id: 'prun_1',
      pipelineId: 'feature',
      definition: {
        id: 'feature',
        name: 'Feature',
        description: '',
        defaultFor: [],
        stages: [stage]
      },
      status: 'running',
      currentStageId: stage.id,
      stages: { [stage.id]: stageState },
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T10:00:00.000Z',
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
  }

  const signals: WorkstreamSignal[] = []
  const returned: string[] = []
  const observations = new Map<string, ObservedStageSession>()

  const monitor = new PipelineMonitor({
    workstreams: {
      get: () => ({ workstream: structuredClone(record) }),
      mutate: async (_id, change) => {
        change(record)
        return structuredClone(record)
      },
      activeIds: async () => [record.id]
    },
    decisions: {
      fileForPipeline: async () => {
        throw new Error('no decision expected')
      }
    },
    signal: (_id, sig) => signals.push(sig),
    observeSession: (binding) =>
      observations.get(binding.sessionId) ?? {
        alive: true,
        status: 'working',
        lastActivityAt: clock
      },
    resolveLocalWorkspace: () => ({
      kind: 'git',
      path: '/tmp/api',
      repoId: 'repo-api',
      branch: 'you/qrk-91'
    }),
    readTreeFingerprint: async () => 'fp_1',
    cancelTurn: async () => undefined,
    stopTerminalTurn: async () => undefined,
    onScopedWorkerReturned: (_workstreamId, stageId, sessionId) => {
      returned.push(`${stageId}:${sessionId}`)
    },
    oldestUnreadSignalAt: () => null,
    isOrchestratorWorking: () => false,
    fenceOrchestratorMailbox: () => undefined,
    notifyOrchestratorUnresponsive: () => undefined,
    dismissOrchestratorUnresponsiveNotice: () => undefined,
    now: () => clock,
    setTimer: () => ({ cancel: () => undefined })
  })

  return {
    monitor,
    signals,
    returned,
    observations,
    advance: async (ms: number) => {
      clock += ms
      await monitor.tick()
    }
  }
}

describe('scoped worker turns on an interactive stage', () => {
  it('reports a scoped worker that finished its turn once, even though the stage is interactive', async () => {
    const h = createHarness()
    await h.monitor.tick()
    h.observations.set('sess_scoped', { alive: true, status: 'idle', hasCompletedTurn: true })

    await h.advance(MONITOR_POLL_MS)
    await h.advance(MONITOR_POLL_MS)

    expect(h.returned).toEqual(['implement:sess_scoped'])
  })

  it('reports again after the scoped worker starts a new turn and finishes it', async () => {
    const h = createHarness()
    await h.monitor.tick()
    h.observations.set('sess_scoped', { alive: true, status: 'idle', hasCompletedTurn: true })
    await h.advance(MONITOR_POLL_MS)
    h.observations.set('sess_scoped', { alive: true, status: 'working' })
    await h.advance(MONITOR_POLL_MS)
    h.observations.set('sess_scoped', { alive: true, status: 'idle', hasCompletedTurn: true })
    await h.advance(MONITOR_POLL_MS)

    expect(h.returned).toEqual(['implement:sess_scoped', 'implement:sess_scoped'])
  })

  it('reports a scoped worker whose agent ended exactly once', async () => {
    const h = createHarness()
    await h.monitor.tick()
    h.observations.set('sess_scoped', { alive: false, status: 'idle' })

    await h.advance(MONITOR_POLL_MS)
    await h.advance(MONITOR_POLL_MS)

    expect(h.returned).toEqual(['implement:sess_scoped'])
  })

  it('does not report a scoped worker that is still working', async () => {
    const h = createHarness()
    await h.monitor.tick()
    h.observations.set('sess_scoped', { alive: true, status: 'working' })

    await h.advance(MONITOR_POLL_MS)
    await h.advance(MONITOR_POLL_MS)

    expect(h.returned).toEqual([])
  })

  it('stays silent for a non-scoped session that finished its turn', async () => {
    const h = createHarness()
    await h.monitor.tick()
    h.observations.set('sess_plain', { alive: true, status: 'idle', hasCompletedTurn: true })

    await h.advance(MONITOR_POLL_MS)
    await h.advance(MONITOR_POLL_MS)

    expect(h.returned).toEqual([])
    expect(h.signals.map((signal) => signal.kind)).not.toContain('stage-session-idle')
  })
})
