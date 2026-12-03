import { app } from 'electron'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { isAgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import type { PublicEvent } from '../../shared/public-rpc/public-events'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import { structuredAgentSessionTabId } from '../../shared/structured-agent-session-projection'
import type { WorkstreamRollup, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import { activeNotificationsById } from '../ipc/native-notification-lifecycle'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { setWorkspaceQuietPredicate } from '../runtime/workspace-notification-mute'
import { setWorkstreamEscalationHandler } from './workstream-escalation-port'
import { WorkstreamEscalations } from './workstream-escalation'
import { WorkstreamMemberIndex } from './workstream-member-index'
import { createMilestoneNotifier } from './workstream-milestone'
import {
  createWorkstreamRollupPort,
  rollupPhaseOfAgentStatus,
  type RollupAgentRow
} from './workstream-rollup-port'
import type { WorkstreamService, WorkstreamPorts } from './workstream-service'
import {
  WorkstreamSupervisor,
  type OrchestratorRuntime,
  type WorkstreamSignal,
  type WorkstreamSignalKind,
  type WorkstreamSignalMailbox
} from './workstream-supervisor'

const STARTUP_CHECK_DELAY_MS = 10_000

type SupervisionPorts = Pick<
  WorkstreamPorts,
  | 'sessionWorkspace'
  | 'launchOrchestrator'
  | 'mintOrchestratorSessionId'
  | 'terminalWorkersWaiting'
  | 'memberExists'
>

export type WorkstreamSupervision = {
  /** The roll-up the service's ports read; usable before the service exists. */
  rollup: (workstream: Workstream) => WorkstreamRollup
  /** Installs the supervisor, the escalation handler, the milestone source and the member mute. */
  start(args: {
    service: WorkstreamService
    ports: SupervisionPorts
    resumeOrchestrator: OrchestratorRuntime['resume']
  }): void
}

function readAgentRows(runtime: QuirkyRuntimeService): RollupAgentRow[] {
  const now = Date.now()
  return (runtime.getAgentStatusSnapshotFn?.() ?? [])
    .filter((row) => !row.providerSessionOnly)
    .map((row) => ({
      paneKey: row.paneKey,
      workspaceId: row.worktreeId ?? runtime.getTerminalWorktreeIdForPaneKey(row.paneKey),
      phase: rollupPhaseOfAgentStatus(
        {
          state: row.state,
          updatedAt: row.receivedAt,
          evidenceObservedAt: row.evidenceObservedAt,
          restoredUnconfirmed: row.restoredUnconfirmed,
          ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
        },
        now
      )
    }))
}

const NORMAL_PRIORITY_SIGNAL_KINDS: ReadonlySet<WorkstreamSignalKind> = new Set([
  'todo-changed',
  'decision-answered',
  'orchestrator-report',
  'user-messaged-orchestrator',
  'rule-changed',
  'liaison-changed'
])

function createMailbox(runtime: QuirkyRuntimeService): WorkstreamSignalMailbox {
  return {
    enqueue: ({ runId, workstreamId, signal }) => {
      const message = runtime.getOrchestrationDb().insertMessage({
        from: `workstream:${workstreamId}`,
        to: `run:${runId}`,
        subject: `Workstream signal: ${signal.kind}`,
        body: signal.summary,
        type: 'workstream_signal',
        priority: NORMAL_PRIORITY_SIGNAL_KINDS.has(signal.kind) ? 'normal' : 'high',
        payload: JSON.stringify(signal satisfies WorkstreamSignal),
        runId,
        ...(signal.envelope?.threadId ? { threadId: signal.envelope.threadId } : {})
      })
      runtime.notifyMessageArrived(message.to_handle, message.type)
      return message.id
    },
    isUnread: (messageId) => runtime.getOrchestrationDb().getMessageById(messageId)?.read === 0
  }
}

/** True when the worker's exit already reached the Run: it reported done, or its exit raised an escalation. */
function workerExitReported(
  runtime: QuirkyRuntimeService,
  args: { runId: string; sessionId: string; exitedAt: number }
): boolean {
  const handle = structuredAgentSessionTabId(args.sessionId)
  return runtime
    .getOrchestrationDb()
    .getAllMessages(`run:${args.runId}`, 200)
    .some(
      (message) =>
        message.from_handle === handle &&
        (message.type === 'worker_done' ||
          (message.type === 'escalation' &&
            Date.parse(message.created_at) >= args.exitedAt - 1_000))
    )
}

function createOrchestratorRuntime(
  runtime: QuirkyRuntimeService,
  ports: SupervisionPorts,
  resume: OrchestratorRuntime['resume']
): OrchestratorRuntime {
  return {
    deathOf: (sessionId) => {
      const evidence = readAgentSessionRecordStore()?.getRecord(sessionId)?.lease.deathEvidence
      return evidence
        ? { dead: true, ownedElsewhere: isAgentSessionQuirkyStopCause(evidence.runtimeEnd) }
        : { dead: false }
    },
    providerConversationOf: (sessionId) => {
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      const head = record ? agentSessionProviderHandleChainHead(record.providerHandleChain) : null
      return head?.handle.nativeId ?? null
    },
    mintSessionId: ports.mintOrchestratorSessionId,
    rebindCoordinator: (runId, sessionId) => {
      if (!isQuirkySessionId(sessionId)) {
        throw new Error(`Not a Quirky session id: ${sessionId}`)
      }
      runtime.getOrchestrationDb().bindRun({
        runId,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorQuirkySessionId: sessionId
      })
    },
    resume,
    launchFresh: (args) => ports.launchOrchestrator(args)
  }
}

function forwardWorkerEdges(supervisor: WorkstreamSupervisor, event: PublicEvent): void {
  const sessionId = typeof event.data.sessionId === 'string' ? event.data.sessionId : null
  if (event.topic !== 'chat' || !sessionId) {
    return
  }
  if (event.type === 'turn.needs-input') {
    void supervisor.onWorkerNeedsInput(sessionId)
  } else {
    supervisor.onWorkerTurnProgress(sessionId)
  }
}

/**
 * Everything the workstream supervisor needs from the runtime, kept out of the orchestration,
 * runtime and notification files: those call registration functions and never import this feature.
 */
export function createWorkstreamSupervision(runtime: QuirkyRuntimeService): WorkstreamSupervision {
  let escalations: WorkstreamEscalations | null = null
  const rollup = createWorkstreamRollupPort({
    readAgentRows: () => readAgentRows(runtime),
    openEscalationWorkerSessionIds: (workstreamId) =>
      escalations?.openWorkerSessionIds(workstreamId) ?? []
  })

  return {
    rollup,
    start: ({ service, ports, resumeOrchestrator }) => {
      let quitting = false
      app.on('before-quit', () => {
        quitting = true
      })
      const escalationHandler = new WorkstreamEscalations({
        workstreams: service,
        registry: {
          register: (spec, origin, options) =>
            runtime.getAskServices().registry.register(spec, origin, options),
          answer: (askId, answers, skipped) =>
            runtime.getAskServices().registry.answer(askId, answers, skipped),
          cancel: (askId, by) => runtime.getAskServices().registry.cancel(askId, by),
          onAskChanged: (listener) => runtime.getAskServices().registry.onAskChanged(listener)
        },
        signal: (workstreamId, signal) => supervisor.signal(workstreamId, signal),
        notify: (notice) => {
          void Promise.resolve(
            getActiveNotificationDeliveryService()?.dispatch({
              source: 'pending-ask',
              title: notice.title,
              body: notice.body,
              notificationId: `ask-pending-${notice.askId}`,
              attentionKey: `workstream-escalation:${notice.askId}`,
              worktreeId: notice.worktreeId,
              paneKey: notice.paneKey,
              isActiveWorktree: false
            })
          ).catch((error) => console.warn('[workstreams] escalation notification failed', error))
        },
        dismissNotice: (askId) => {
          const id = `ask-pending-${askId}`
          activeNotificationsById.get(id)?.notification.close()
          runtime.dismissMobileNotification(id)
        },
        now: Date.now
      })
      escalations = escalationHandler
      const supervisor = new WorkstreamSupervisor({
        service,
        mailbox: createMailbox(runtime),
        orchestrator: createOrchestratorRuntime(runtime, ports, resumeOrchestrator),
        escalations: escalationHandler,
        sessionWorkspace: ports.sessionWorkspace,
        terminalWorkersWaiting: ports.terminalWorkersWaiting,
        memberExists: ports.memberExists,
        workerExitReported: (args) => workerExitReported(runtime, args),
        isShuttingDown: () => quitting,
        now: Date.now,
        setTimer: (run, delayMs) => {
          const timer = setTimeout(run, delayMs)
          timer.unref()
          return { cancel: () => clearTimeout(timer) }
        }
      })

      setWorkstreamEscalationHandler(escalationHandler)
      service.setUserTodoChangeHandler(supervisor.onUserTodoChange)
      service.setSignalHandler((workstreamId, signal, target) =>
        supervisor.signal(workstreamId, signal, target)
      )
      service.setMilestoneHandler(
        createMilestoneNotifier({
          sender: () => getActiveNotificationDeliveryService(),
          now: Date.now
        })
      )
      const members = new WorkstreamMemberIndex(service)
      setWorkspaceQuietPredicate((workspaceId) => members.isMemberWorkspace(workspaceId))
      void members.start()

      // the stores these watch open lazily, so nothing is touched until a workstream is active
      let watching = false
      const watchWhenActive = async (): Promise<void> => {
        if (watching || (await service.list({})).length === 0) {
          return
        }
        watching = true
        const askServices = runtime.getAskServices()
        escalationHandler.start(
          askServices.db
            .listPending()
            .map((row) => ({ askId: row.ask_id, requestId: row.request_id }))
        )
        runtime.publicEvents.subscribe((event) => forwardWorkerEdges(supervisor, event))
        const store = await runtime.openAgentSessionRecordStore()
        store.onDeathEvidence((sessionId) => void supervisor.onSessionDeath(sessionId))
      }
      service.onChanged(() => {
        void watchWhenActive().catch((error) =>
          console.warn('[workstreams] could not start supervision', error)
        )
      })
      void supervisor.start().then(watchWhenActive)
      const startupCheck = setTimeout(() => void supervisor.checkAll(), STARTUP_CHECK_DELAY_MS)
      startupCheck.unref()
    }
  }
}
