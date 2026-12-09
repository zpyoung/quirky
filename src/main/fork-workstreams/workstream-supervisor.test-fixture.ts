import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  ActivityEntry,
  Workstream,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'
import { setReplacementSessionStopper } from './workstream-liaison-lifecycle'
import type { TerminalWorkerWait } from './workstream-service-ports'
import {
  WorkstreamSupervisor,
  type LiaisonPatch,
  type OrchestratorDeath,
  type OrchestratorPatch,
  type WorkstreamSignal
} from './workstream-supervisor'

export const HOME: WorkspaceKey = 'folder:home1'
export const UI_WORKSPACE: WorkspaceKey = 'worktree:wt-ui'
export const MINUTE = 60_000
export const LIAISON_SESSION = 'liaison_0'
export const LIAISON_RUN = 'liaison_run'

export function baseWorkstream(): Workstream {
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
    home: { hostId: 'local', workspaceKey: HOME, folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch_0',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [
      {
        hostId: 'local',
        workspaceKey: UI_WORKSPACE,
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

export function summaryOf(record: Workstream): WorkstreamSummary {
  return {
    id: record.id,
    name: record.name,
    tracker: record.tracker,
    archivedAt: record.archivedAt,
    rollup: { needsYou: 0, working: 0, done: 0 },
    liveWorkerCount: 0,
    home: record.home,
    orchestrator: {
      agentSessionId: record.orchestrator.agentSessionId,
      state: record.orchestrator.state
    }
  }
}

export type SentMessage = { id: string; runId: string; signal: WorkstreamSignal; read: boolean }

export type Harness = ReturnType<typeof build>

export function build() {
  let record = baseWorkstream()
  let clock = Date.parse('2026-12-02T10:00:00.000Z')
  const listeners = new Set<(id: string) => void>()
  const emit = (): void => listeners.forEach((listener) => listener(record.id))
  const messages: SentMessage[] = []
  const timers: { run: () => void; delayMs: number; cancelled: boolean }[] = []
  const deadSessions = new Map<string, OrchestratorDeath>()
  const orchestratorCalls = {
    resume: new Array<{ sessionId: string; providerSessionId: string }>(),
    fresh: new Array<{ sessionId: string; prompt: string }>(),
    rebinds: new Array<string>()
  }
  const liaisonCalls = {
    resume: new Array<{ sessionId: string; providerSessionId: string }>(),
    fresh: new Array<{ sessionId: string; prompt: string }>(),
    rebinds: new Array<string>()
  }
  const heartbeatDefaults: { heartbeatMinutes: number | null } = { heartbeatMinutes: 5 }
  const state = {
    resumeFails: false,
    freshFails: false,
    sessionRecords: new Map<string, boolean>(),
    shuttingDown: false,
    exitReported: false,
    workspaceOf: new Map<string, { hostId: string; workspaceKey: WorkspaceKey }>(),
    escalationEdges: new Array<string>(),
    terminalWaits: new Array<TerminalWorkerWait>(),
    quiet: new Array<{ dispatchId: string; handle: string | null; quietMinutes: number }>(),
    quietMissed: new Array<number>(),
    ...heartbeatDefaults,
    existence: new Map<string, boolean | 'unverified'>(),
    existenceChecks: new Array<string>(),
    removals: new Array<{ worktreeId: string; hostId?: string; changesUnknown?: boolean }>(),
    stopped: new Array<string>(),
    launchedLiaison: new Array<string>()
  }
  let minted = 0
  let whileLaunching: (() => void) | null = null

  const service = {
    list: () => Promise.resolve(record.archivedAt === null ? [summaryOf(record)] : []),
    get: (id: string) => {
      if (id !== record.id) {
        throw new Error('workstream_not_found')
      }
      return { workstream: structuredClone(record) }
    },
    onChanged: (listener: (id: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    appendActivity: (_id: string, entry: ActivityEntry) => {
      record = { ...record, activity: [...record.activity, entry] }
      emit()
      return Promise.resolve()
    },
    updateOrchestrator: (_id: string, patch: OrchestratorPatch) => {
      record = { ...record, orchestrator: { ...record.orchestrator, ...patch } }
      emit()
      return Promise.resolve(structuredClone(record))
    },
    updateLiaison: (_id: string, patch: LiaisonPatch) => {
      const { expect: expected, ...fields } = patch
      const seatHeld =
        expected === undefined ||
        (record.liaison?.runId === expected.runId &&
          record.liaison.agentSessionId === expected.agentSessionId &&
          (expected.enabled !== true || record.settings.liaisonEnabled === true))
      if (seatHeld) {
        record = {
          ...record,
          liaison: record.liaison ? { ...record.liaison, ...fields } : record.liaison
        }
        emit()
      }
      return Promise.resolve(structuredClone(record))
    },
    noteWorktreeRemoved: (
      worktreeId: string,
      hostId?: string,
      options?: { changesUnknown?: boolean }
    ) => {
      state.removals.push({ worktreeId, hostId, changesUnknown: options?.changesUnknown })
      record = {
        ...record,
        members: record.members.filter(
          (member) => member.hostId !== hostId || member.workspaceKey !== `worktree:${worktreeId}`
        )
      }
      return Promise.resolve()
    }
  }

  setReplacementSessionStopper((sessionId) => {
    state.stopped.push(sessionId)
    return Promise.resolve()
  })

  const supervisor = new WorkstreamSupervisor({
    service,
    mailbox: {
      enqueue: ({ runId, signal }) => {
        const id = `msg_${messages.length + 1}`
        messages.push({ id, runId, signal, read: false })
        return id
      },
      isUnread: (messageId) => messages.find((message) => message.id === messageId)?.read === false
    },
    orchestrator: {
      deathOf: (sessionId) => deadSessions.get(sessionId) ?? { dead: false },
      providerConversationOf: (sessionId) =>
        sessionId === 'orch_0'
          ? 'provider-conv-1'
          : sessionId === LIAISON_SESSION
            ? 'provider-liaison-1'
            : null,
      mintSessionId: () => `orch_${(minted += 1)}`,
      rebindCoordinator: (runId, sessionId) => {
        const calls = runId === LIAISON_RUN ? liaisonCalls : orchestratorCalls
        calls.rebinds.push(sessionId)
      },
      resume: ({ sessionId, providerSessionId, role }) => {
        const calls = role === 'liaison' ? liaisonCalls : orchestratorCalls
        calls.resume.push({ sessionId, providerSessionId })
        whileLaunching?.()
        return state.resumeFails ? Promise.reject(new Error('refused')) : Promise.resolve()
      },
      launchFresh: ({ sessionId, prompt, role }) => {
        const calls = role === 'liaison' ? liaisonCalls : orchestratorCalls
        calls.fresh.push({ sessionId, prompt })
        whileLaunching?.()
        return state.freshFails ? Promise.reject(new Error('refused')) : Promise.resolve()
      }
    },
    escalations: {
      workerResolved: (sessionId) => state.escalationEdges.push(`resolved:${sessionId}`),
      workerEnded: (sessionId) => state.escalationEdges.push(`ended:${sessionId}`)
    },
    sessionWorkspace: (sessionId) => Promise.resolve(state.workspaceOf.get(sessionId) ?? null),
    workerExitReported: () => state.exitReported,
    sessionRecordExists: (sessionId) => state.sessionRecords.get(sessionId) ?? null,
    launchMissingLiaison: (id) => {
      state.launchedLiaison.push(id)
      return Promise.resolve()
    },
    terminalWorkersWaiting: () => Promise.resolve(state.terminalWaits),
    quietWorkers: (_runId, missedHeartbeats) => {
      state.quietMissed.push(missedHeartbeats)
      return state.quiet
    },
    heartbeatIntervalMinutes: () => state.heartbeatMinutes,
    memberExists: (member) => {
      const key = `${member.hostId}|${member.workspaceKey}`
      state.existenceChecks.push(key)
      return Promise.resolve(state.existence.get(key) ?? 'unverified')
    },
    isShuttingDown: () => state.shuttingDown,
    now: () => clock,
    setTimer: (run, delayMs) => {
      const timer = { run, delayMs, cancelled: false }
      timers.push(timer)
      return {
        cancel: () => {
          timer.cancelled = true
        }
      }
    }
  })

  return {
    supervisor,
    service,
    messages,
    timers,
    deadSessions,
    orchestratorCalls,
    liaisonCalls,
    state,
    current: () => record,
    duringLaunch: (change: () => void) => {
      whileLaunching = change
    },
    advance: (ms: number) => {
      clock += ms
    },
    fireTimers: async () => {
      for (const timer of timers.splice(0)) {
        if (!timer.cancelled) {
          timer.run()
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    edit: (change: (draft: Workstream) => void) => {
      const draft = structuredClone(record)
      change(draft)
      record = draft
      emit()
    },
    enableLiaison: () => {
      record = {
        ...record,
        settings: { ...record.settings, liaisonEnabled: true },
        liaison: {
          agent: 'claude',
          model: null,
          agentSessionId: LIAISON_SESSION,
          providerSessionId: null,
          runId: LIAISON_RUN,
          state: 'running',
          restarts: []
        }
      }
      emit()
    }
  }
}
