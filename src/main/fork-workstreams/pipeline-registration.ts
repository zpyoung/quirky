import { dirname } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../shared/execution-host'
import {
  WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY,
  WORKSTREAM_PIPELINES_PEER_TASKS_CAPABILITY,
  WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY
} from '../../shared/fork-workstreams/pipeline-capability'
import { peerMemberStateSchema } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type { PeerMemberState } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { PIPELINES_CHANGED_CHANNEL } from '../../shared/fork-workstreams/workstreams-bridge-contract'
import { isTerminalHandle } from '../../shared/terminal-handle-prefix'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { sendToTrustedUIRenderer } from '../ipc/ui'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { registerHostTurnObserverListener } from '../native-chat/agent-session-wire/structured-agent-session-turn-observer'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { Store } from '../persistence'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { setWorkstreamOrchestratorActivityHook } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import { bindWorkstreamPipelines } from '../runtime/rpc/methods/fork-workstreams/pipelines'
import { bindScopedWorkerPeer } from '../runtime/rpc/methods/fork-workstreams/scoped-worker-peer-methods'
import {
  PipelineGateRunner,
  createLocalWorkspaceResolver,
  createStructuredSessionStatusReader
} from './pipeline-gate-runner'
import { defaultReadGitDirty, defaultReadGitHead } from './pipeline-git-readers'
import { PipelineLockedTests } from './pipeline-locked-tests'
import { PipelineMonitor } from './pipeline-monitor'
import {
  createEnabledAgentsReader,
  createPipelineSessionPorts,
  createPipelineStageSkillLister,
  createSkillAvailabilityChecker,
  createStageWorkerLauncher,
  workspaceKeyForSession
} from './pipeline-registration-ports'
import { PipelineStore } from './pipeline-store'
import { interruptRemoteSession } from './remote-session-liveness'
import {
  bindPeerTaskPort,
  createPeerTaskPort,
  routeGitDirtyReader,
  routeGitHeadReader
} from './scoped-worker-peer-client'
import type { WorkstreamSupervision } from './supervisor-registration'
import { readAgentRows } from './workstream-agent-rows'
import { WorkstreamAuthorship } from './workstream-authorship'
import { workstreamError } from './workstream-escalation-port'
import { callPeer } from './workstream-host-reads'
import { registerWorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import { WorkstreamPipelines } from './workstream-pipelines'
import type { WorkstreamPorts, WorkstreamService } from './workstream-service'
import type { OrchestratorRuntime } from './workstream-supervisor'

function createPeerCapabilityPort(runtime: QuirkyRuntimeService) {
  const hasPeerCapability = async (environmentId: string, capability: string): Promise<boolean> => {
    try {
      const raw = await callPeer(runtime, environmentId, 'status.get', undefined, 15_000)
      return (
        typeof raw === 'object' &&
        raw !== null &&
        'capabilities' in raw &&
        Array.isArray(raw.capabilities) &&
        raw.capabilities.includes(capability)
      )
    } catch {
      return false
    }
  }

  const readPeerMemberState = async (
    hostId: string,
    workspaceKey: string,
    base?: string
  ): Promise<PeerMemberState | null> => {
    const host = parseExecutionHostId(hostId)
    if (host?.kind !== 'runtime') {
      return null
    }
    if (!(await hasPeerCapability(host.environmentId, WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY))) {
      return null
    }
    try {
      const raw = await callPeer(runtime, host.environmentId, 'pipeline.readMemberState', {
        workspaceKey,
        ...(base ? { base } : {})
      })
      return peerMemberStateSchema.parse(raw)
    } catch {
      return null
    }
  }

  return { hasPeerCapability, readPeerMemberState }
}

export function registerWorkstreamPipelines(args: {
  runtime: QuirkyRuntimeService
  store: Store
  isServeMode: boolean
  service: WorkstreamService
  ports: WorkstreamPorts
  supervision: WorkstreamSupervision
  resumeOrchestrator: OrchestratorRuntime['resume']
}): void {
  const { runtime, store, isServeMode, service, ports, supervision, resumeOrchestrator } = args
  const userDataDir = dirname(store.getDataFile())

  const pipelineStore = new PipelineStore(() => store.getSettings().workspaceDir)
  try {
    pipelineStore.watch()
  } catch (error) {
    console.warn('[pipelines] could not watch pipelines directory', error)
  }
  pipelineStore.onChanged(() => {
    if (!isServeMode) {
      sendToTrustedUIRenderer(PIPELINES_CHANGED_CHANNEL, undefined)
    }
    try {
      runtime.notifyReposChangedForRemoteClients()
    } catch (error) {
      console.error('[pipelines] failed to notify remote clients of pipeline change', error)
    }
  })

  const resolveLocalWorkspace = createLocalWorkspaceResolver(runtime)
  const listStructuredSessionStatuses = createStructuredSessionStatusReader(
    getStructuredAgentSessionHost
  )

  const authorship = new WorkstreamAuthorship({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id)
    },
    resolveMemberPath: async (member) => {
      if (member.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return null
      }
      const resolved = await resolveLocalWorkspace(member.workspaceKey)
      return resolved?.path ?? null
    },
    workspaceKeyForDirectory: (directory) => {
      const folder = runtime.listFolderWorkspaces().find((entry) => entry.folderPath === directory)
      return folder ? folderWorkspaceKey(folder.id) : null
    },
    sessionInfo: (sessionId) => {
      const record =
        getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ??
        readAgentSessionRecordStore()?.getRecord(sessionId)
      if (!record) {
        return null
      }
      return {
        agent: record.provider,
        model: typeof record.options?.model === 'string' ? record.options.model : null,
        workspaceKey: workspaceKeyForSession(record.location)
      }
    }
  })
  registerHostTurnObserverListener(authorship.turnListener)

  const { hasPeerCapability, readPeerMemberState } = createPeerCapabilityPort(runtime)
  bindPeerTaskPort(
    createPeerTaskPort({
      capability: WORKSTREAM_PIPELINES_PEER_TASKS_CAPABILITY,
      hasCapability: hasPeerCapability,
      callPeer: (environmentId, method, params, timeoutMs) =>
        callPeer(runtime, environmentId, method, params, timeoutMs)
    })
  )
  const lockedTests = new PipelineLockedTests(userDataDir)
  const gateRunner = new PipelineGateRunner({
    userDataDir,
    lockedTests,
    resolveLocalWorkspace,
    readAgentRows: () => readAgentRows(runtime),
    listStructuredSessionStatuses,
    turnsStartedIn: (workspaceKey) => authorship.turnsStartedIn(workspaceKey),
    getHostedReviewForBranch: (reviewArgs) => runtime.getHostedReviewForBranch(reviewArgs),
    peer: {
      hasCapability: hasPeerCapability,
      callPeer: (environmentId, method, params, timeoutMs) =>
        callPeer(runtime, environmentId, method, params, timeoutMs)
    }
  })

  const sessionPorts = createPipelineSessionPorts(runtime)
  const stopTerminalTurn = async (sessionId: string): Promise<unknown> =>
    (await interruptRemoteSession(runtime, sessionId)) ||
    runtime.sendTerminal(
      sessionId,
      { text: '', enter: false, interrupt: true },
      { inputKind: 'driving' }
    )
  let pipelines!: WorkstreamPipelines
  let monitor!: PipelineMonitor

  const startedSupervision = supervision.start({
    service,
    ports,
    resumeOrchestrator,
    onDecisionsReady: async () => {
      await gateRunner.reconcilePeerGateRuns().catch((error) => {
        console.warn('[pipelines] peer gate reconciliation failed', error)
      })
      await pipelines.start().catch((error) => {
        console.warn('[pipelines] pipeline reconciliation failed', error)
      })
      monitor.start()
    }
  })

  pipelines = new WorkstreamPipelines({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id),
      resolveId: (id, caller) => service.resolveId(id, caller)
    },
    pipelines: pipelineStore,
    decisions: startedSupervision.decisions,
    gateRunner,
    signal: (workstreamId, signal, target) =>
      startedSupervision.supervisor.signal(workstreamId, signal, target),
    resolveLocalWorkspace,
    resolveAnchorRepoPath: (repoId) => store.getRepo(repoId)?.path ?? null,
    enabledAgents: createEnabledAgentsReader(store),
    tierOverrides: () => store.getSettings().pipelineTierOverrides,
    skillAvailability: createSkillAvailabilityChecker(store),
    launchWorker: createStageWorkerLauncher(runtime, authorship),
    sendTurn: sessionPorts.sendStructuredTurn,
    isSessionAlive: sessionPorts.isSessionAlive,
    stopSession: sessionPorts.stopSession,
    userDataDir,
    readGitHead: routeGitHeadReader(defaultReadGitHead),
    readGitDirty: routeGitDirtyReader(defaultReadGitDirty),
    readPeerMemberState,
    isMemberBusy: (workspaceKey) => gateRunner.isMemberBusy(workspaceKey),
    retireWithdrawnAsks: (workstream, withdrawn) =>
      startedSupervision.retireWithdrawnAsks(workstream, withdrawn),
    forwardWorkerAnswer: sessionPorts.forwardWorkerAnswer,
    onTimersReset: (_workstreamId, sessionId) => {
      monitor.resetSessionTimers(sessionId)
    },
    onSessionStopped: (_workstreamId, sessionId) => {
      monitor.removeSession(sessionId)
    },
    onPipelineCompleted: (workstreamId) => service.oneOff.archiveWhenFinished(workstreamId),
    hostSupportsStageKinds: async (hostId) => {
      const host = parseExecutionHostId(hostId)
      return (
        host?.kind === 'runtime' &&
        (await hasPeerCapability(host.environmentId, WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY))
      )
    }
  })

  monitor = new PipelineMonitor({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => (await service.list({})).map((summary) => summary.id)
    },
    decisions: startedSupervision.decisions,
    signal: (workstreamId, signal, target) =>
      startedSupervision.supervisor.signal(workstreamId, signal, target),
    observeSession: sessionPorts.observeSession,
    readPendingPrompt: sessionPorts.readPendingPrompt,
    resolveLocalWorkspace,
    readPeerMemberState: (hostId, workspaceKey) => readPeerMemberState(hostId, workspaceKey),
    // a terminal-hosted worker whose binding says chat has no structured turn to cancel
    cancelTurn: (sessionId, turnId) =>
      isTerminalHandle(sessionId)
        ? stopTerminalTurn(sessionId)
        : sessionPorts.cancelStructuredTurn(sessionId, turnId),
    stopTerminalTurn,
    onScopedWorkerReturned: (workstreamId, stageId, sessionId) =>
      pipelines.onScopedWorkerReturned(workstreamId, stageId, sessionId),
    oldestUnreadSignalAt: (runId) => startedSupervision.oldestUnreadStageSignalAt(runId),
    isOrchestratorWorking: async (workstream) => {
      const orchId = workstream.orchestrator.agentSessionId
      if (!orchId) {
        return false
      }
      const host = getStructuredAgentSessionHost()
      if (host) {
        return await host.isWorking(orchId).catch(() => false)
      }
      return false
    },
    fenceOrchestratorMailbox: (runId) => startedSupervision.fenceOrchestratorMailbox(runId),
    notifyOrchestratorUnresponsive: (workstream, stage) => {
      void Promise.resolve(
        getActiveNotificationDeliveryService()?.dispatch({
          source: 'pending-ask',
          title: `${workstream.name}: waiting on orchestrator`,
          body: `Orchestrator has not responded on ${stage.name}`,
          notificationId: `workstream-unresponsive-${workstream.id}`,
          attentionKey: `workstream-unresponsive:${workstream.id}`,
          worktreeId: workstream.home.workspaceKey,
          isActiveWorktree: false
        })
      ).catch(() => undefined)
    },
    dismissOrchestratorUnresponsiveNotice: (workstreamId) => {
      startedSupervision.dismissNotification(`workstream-unresponsive-${workstreamId}`)
    }
  })

  startedSupervision.decisions.setStageHooks(pipelines.stageHooks())
  startedSupervision.supervisor.setPipelineMonitor(monitor)
  bindWorkstreamPipelines(runtime, {
    store: pipelineStore,
    pipelines,
    gateRunner,
    monitor,
    listStageSkills: createPipelineStageSkillLister(store)
  })
  bindScopedWorkerPeer(runtime, { userDataDir, resolveLocalWorkspace })
  setWorkstreamOrchestratorActivityHook((workstreamId) => {
    void monitor.acknowledgeOrchestratorActivity(workstreamId).catch(() => undefined)
  })
  registerWorkstreamLifecyclePipelineHooks(ports, {
    validatePipelineBeforeCreate: async (pipelineId) => {
      const entry = await pipelineStore.get(pipelineId)
      if (!entry.valid || !entry.definition) {
        throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`, {
          issues: entry.issues
        })
      }
    },
    onPipelineApplyOnCreate: async (workstreamId, pipelineId, startStageId) => {
      await pipelines.apply(
        workstreamId,
        { pipelineId, ...(startStageId ? { startStageId } : {}) },
        { agentSessionId: null, userTransport: true }
      )
    },
    onDecisionsWithdrawn: (workstream, withdrawn) =>
      startedSupervision.retireWithdrawnAsks(workstream, withdrawn),
    onWorkstreamClosed: async (workstream) => {
      const run = workstream.pipelineRun
      if (!run) {
        return
      }
      for (const stageState of Object.values(run.stages)) {
        for (const binding of stageState.sessions) {
          if (binding.endedAt === null) {
            await sessionPorts.stopSession(binding.sessionId).catch(() => undefined)
            monitor.removeSession(binding.sessionId)
          }
        }
      }
    }
  })
}
