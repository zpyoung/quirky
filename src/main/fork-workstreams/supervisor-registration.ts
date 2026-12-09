import { app } from 'electron'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { isAgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import type { PublicEvent } from '../../shared/public-rpc/public-events'
import { isQuirkySessionId } from '../../shared/quirky-session-address'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { DECISION_REQUEST_ID_PREFIX } from '../../shared/fork-workstreams/workstream-decision-types'
import type { WorkstreamRollup, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isAvatarPresent, offerToAvatar, resolveAvatarItem } from '../avatar/avatar-offer'
import { escalationOfferInput } from '../avatar/avatar-offer-inputs'
import { setWorkstreamLabelReader } from '../needs-you/sources/item-origin'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import { activeNotificationsById } from '../ipc/native-notification-lifecycle'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { setWorkspaceQuietPredicate } from '../runtime/workspace-notification-mute'
import { setWorkspaceCleanupWorkstreamMembership } from '../workspace-cleanup-holds'
import { setWorkstreamEscalationHandler } from './workstream-escalation-port'
import { WorkstreamDecisions, setWorkstreamDecisions } from './workstream-decisions'
import type { DecisionNotice, DecisionTarget } from './workstream-decisions'
import { WorkstreamEscalations, escalationAskRegistry } from './workstream-escalation'
import { setLiaisonStateListener } from './workstream-liaison-lifecycle'
import { WorkstreamMemberIndex } from './workstream-member-index'
import { createMilestoneRecorder } from './workstream-milestone'
import { createWorkstreamRollupPort } from './workstream-rollup-port'
import { readAgentRows } from './workstream-agent-rows'
import type { WorkstreamService, WorkstreamPorts } from './workstream-service'
import {
  WorkstreamSupervisor,
  type OrchestratorRuntime,
  type WorkstreamSignal,
  type WorkstreamSignalMailbox
} from './workstream-supervisor'

const STARTUP_CHECK_DELAY_MS = 10_000
const DECISION_BATCH_NOTIFICATION_PREFIX = 'workstream-decisions:'

type SupervisionPorts = Pick<
  WorkstreamPorts,
  | 'sessionWorkspace'
  | 'launchOrchestrator'
  | 'mintOrchestratorSessionId'
  | 'terminalWorkersWaiting'
  | 'quietWorkers'
  | 'heartbeatIntervalMinutes'
  | 'memberExists'
>

export type WorkstreamSupervisionStarted = {
  decisions: WorkstreamDecisions
  supervisor: WorkstreamSupervisor
  fenceOrchestratorMailbox: (runId: string) => void
  oldestUnreadStageSignalAt: (runId: string) => number | null
  retireWithdrawnAsks: (
    workstream: Workstream,
    withdrawn: readonly { decisionId: string; askId: string | null; batchId: string | null }[]
  ) => void
  dismissNotification: (notificationId: string) => void
}

export type WorkstreamSupervision = {
  /** The roll-up the service's ports read; usable before the service exists. */
  rollup: (workstream: Workstream) => WorkstreamRollup
  /** Installs the supervisor, the escalation handler, the milestone source and the member mute. */
  start(args: {
    service: WorkstreamService
    ports: SupervisionPorts
    resumeOrchestrator: OrchestratorRuntime['resume']
    onDecisionsReady?: () => Promise<void> | void
  }): WorkstreamSupervisionStarted
}

function decisionPaneKey(workstream: Workstream, target: DecisionTarget): string | null {
  const sessionId =
    target === 'liaison'
      ? (workstream.liaison?.agentSessionId ?? null)
      : workstream.orchestrator.agentSessionId
  return sessionId
    ? structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
    : null
}

function dispatchDecisionNotice(notice: DecisionNotice): void {
  const isBatch = notice.notificationId.startsWith(DECISION_BATCH_NOTIFICATION_PREFIX)
  void Promise.resolve(
    getActiveNotificationDeliveryService()?.dispatch({
      source: isBatch ? 'workstream-decisions' : 'pending-ask',
      title: notice.title,
      body: notice.body,
      notificationId: notice.notificationId,
      attentionKey: `workstream-decision:${notice.notificationId}`,
      worktreeId: notice.worktreeId,
      paneKey: notice.paneKey,
      ...(notice.workstream ? { workstreamId: notice.workstream.workstreamId } : {}),
      ...(notice.surface ? { surface: notice.surface } : {}),
      isActiveWorktree: false
    })
  ).catch((error) => console.warn('[workstreams] decision notification failed', error))
}

/** False when no worker is working and the orchestrator is idle, so only the user can move things. */
function workstreamCanMove(
  runtime: QuirkyRuntimeService,
  rollup: (workstream: Workstream) => WorkstreamRollup,
  service: WorkstreamService,
  workstreamId: string
): boolean {
  const { workstream } = service.get(workstreamId)
  if (rollup(workstream).working > 0) {
    return true
  }
  const paneKey = decisionPaneKey(workstream, 'orchestrator')
  return readAgentRows(runtime).some((row) => row.paneKey === paneKey && row.phase === 'working')
}

function dismissNotification(runtime: QuirkyRuntimeService, notificationId: string): void {
  activeNotificationsById.get(notificationId)?.notification.close()
  runtime.dismissMobileNotification(notificationId)
}

const NORMAL_PRIORITY_SIGNAL_KINDS: Record<string, true> = {
  'todo-changed': true,
  'decision-answered': true,
  'orchestrator-report': true,
  'user-messaged-orchestrator': true,
  'rule-changed': true,
  'liaison-changed': true,
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-opened': true,
  'stage-skipped': true,
  'stage-passed': true,
  'stage-session-launched': true,
  'stage-round-finished': true,
  'stage-gate-passed': true
}

function createMailbox(runtime: QuirkyRuntimeService): WorkstreamSignalMailbox {
  return {
    enqueue: ({ runId, workstreamId, signal }) => {
      const message = runtime.getOrchestrationDb().insertMessage({
        from: `workstream:${workstreamId}`,
        to: `run:${runId}`,
        subject: `Workstream signal: ${signal.kind}`,
        body: signal.summary,
        type: 'workstream_signal',
        priority: Object.hasOwn(NORMAL_PRIORITY_SIGNAL_KINDS, signal.kind) ? 'normal' : 'high',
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

function oldestUnreadStageSignalAt(runtime: QuirkyRuntimeService, runId: string): number | null {
  try {
    const rows = runtime
      .getOrchestrationDb()
      .getUnreadMessages(`run:${runId}`, ['workstream_signal'])
    let oldest: number | null = null
    for (const row of rows) {
      let isPipelineSignal = false
      if (row.payload) {
        try {
          const parsed: unknown = JSON.parse(row.payload)
          const kind =
            parsed && typeof parsed === 'object' && 'kind' in parsed ? parsed.kind : undefined
          isPipelineSignal =
            typeof kind === 'string' && (kind.startsWith('stage-') || kind.startsWith('pipeline-'))
        } catch {
          isPipelineSignal = false
        }
      }
      if (!isPipelineSignal) {
        continue
      }
      const timestamp = Date.parse(row.created_at)
      if (Number.isFinite(timestamp) && (oldest === null || timestamp < oldest)) {
        oldest = timestamp
      }
    }
    return oldest
  } catch {
    return null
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
      // a close the host asked for (Stop, interrupt) leaves the chat idle and resumable
      return evidence && !evidence.hostClosed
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
      escalations?.openWorkerSessionIds(workstreamId) ?? [],
    readOpenAsks: () => {
      try {
        return runtime.getAskServices().registry.listOpen()
      } catch {
        return []
      }
    }
  })

  return {
    rollup,
    start: ({ service, ports, resumeOrchestrator, onDecisionsReady }) => {
      setWorkstreamLabelReader((workstreamId) => {
        try {
          return service.get(workstreamId).workstream.name
        } catch {
          // a workstream that is gone has no name to print
          return null
        }
      })
      let quitting = false
      app.on('before-quit', () => {
        quitting = true
      })
      const registry = escalationAskRegistry(() => runtime.getAskServices().registry)
      const decisions = new WorkstreamDecisions({
        workstreams: {
          get: (id) => service.get(id),
          resolveId: (id, caller) => service.resolveId(id, caller),
          mutate: (id, change) => service.mutate(id, change),
          activeIds: async () => (await service.list({})).map((summary) => summary.id)
        },
        registry,
        signal: (workstreamId, target, signal) => supervisor.signal(workstreamId, signal, target),
        notify: dispatchDecisionNotice,
        dismissNotice: (notificationId) => dismissNotification(runtime, notificationId),
        canMove: (workstreamId) => workstreamCanMove(runtime, rollup, service, workstreamId),
        paneKeyFor: decisionPaneKey,
        roleOf: (workstreamId, caller) => service.roleFor(workstreamId, caller),
        now: Date.now,
        setTimer: (run, delayMs) => {
          const timer = setTimeout(run, delayMs)
          timer.unref()
          return () => clearTimeout(timer)
        },
        avatar: { isPresent: isAvatarPresent, offer: offerToAvatar, resolve: resolveAvatarItem }
      })
      const escalationHandler = new WorkstreamEscalations({
        workstreams: service,
        registry,
        decisions,
        signal: (workstreamId, signal) => supervisor.signal(workstreamId, signal),
        notify: (notice) => {
          const request: NotificationDispatchRequest = {
            source: 'pending-ask',
            title: notice.title,
            body: notice.body,
            notificationId: `ask-pending-${notice.askId}`,
            attentionKey: `workstream-escalation:${notice.askId}`,
            worktreeId: notice.worktreeId,
            paneKey: notice.paneKey,
            isActiveWorktree: false
          }
          const offered = offerToAvatar(
            escalationOfferInput({
              askId: notice.askId,
              workstreamId: notice.workstreamId,
              worktreeId: notice.worktreeId,
              question: notice.body,
              floor: notice.floor,
              notice: request
            })
          )
          if (offered === 'held') {
            return
          }
          void Promise.resolve(getActiveNotificationDeliveryService()?.dispatch(request)).catch(
            (error) => console.warn('[workstreams] escalation notification failed', error)
          )
        },
        dismissNotice: (askId) => {
          dismissNotification(runtime, `ask-pending-${askId}`)
          resolveAvatarItem(holdKeyOf({ kind: 'workstream-escalation', askId }))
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
        quietWorkers: ports.quietWorkers,
        heartbeatIntervalMinutes: ports.heartbeatIntervalMinutes,
        memberExists: ports.memberExists,
        workerExitReported: (args) => workerExitReported(runtime, args),
        sessionRecordExists: (sessionId) => {
          const store = readAgentSessionRecordStore()
          return store ? store.getRecord(sessionId) !== null : null
        },
        launchMissingLiaison: async (workstreamId) => {
          await service.recoverMissingLiaisonSeat(workstreamId)
        },
        isShuttingDown: () => quitting,
        now: Date.now,
        setTimer: (run, delayMs) => {
          const timer = setTimeout(run, delayMs)
          timer.unref()
          return { cancel: () => clearTimeout(timer) }
        }
      })

      setWorkstreamEscalationHandler(escalationHandler)
      setWorkstreamDecisions(decisions)
      setLiaisonStateListener((workstreamId, state) => {
        const settled =
          state === 'stopped'
            ? decisions.onLiaisonStopped(workstreamId)
            : decisions.onLiaisonRunning(workstreamId)
        settled.catch((error) =>
          console.warn('[workstreams] could not move decisions for the liaison', error)
        )
      })
      service.setUserTodoChangeHandler(supervisor.onUserTodoChange)
      service.setSignalHandler((workstreamId, signal, target) =>
        supervisor.signal(workstreamId, signal, target)
      )
      service.setMilestoneHandler(createMilestoneRecorder({ now: Date.now, offer: offerToAvatar }))
      const members = new WorkstreamMemberIndex(service)
      setWorkspaceQuietPredicate((workspaceId) => members.isMemberWorkspace(workspaceId))
      setWorkspaceCleanupWorkstreamMembership((worktreeId) => members.isMemberWorkspace(worktreeId))
      void members.start()

      // the stores these watch open lazily, so nothing is touched until a workstream is active
      let watching = false
      const watchWhenActive = async (): Promise<void> => {
        if (watching || (await service.list({})).length === 0) {
          return
        }
        watching = true
        const askServices = runtime.getAskServices()
        const pending = askServices.db
          .listPending()
          .map((row) => ({ askId: row.ask_id, requestId: row.request_id }))
        escalationHandler.start(pending)
        await decisions
          .start(
            pending.filter((row) => row.requestId.startsWith(`${DECISION_REQUEST_ID_PREFIX}:`))
          )
          .catch((error: unknown) =>
            console.warn('[workstreams] could not reconcile decision asks', error)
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
      void supervisor
        .start()
        .then(watchWhenActive)
        .then(() => onDecisionsReady?.())
        .catch((error: unknown) =>
          console.warn('[workstreams] pipeline startup hook failed', error)
        )
      const checkWhenSessionStoreOpen = async (): Promise<void> => {
        if ((await service.list({})).length > 0) {
          await runtime.openAgentSessionRecordStore()
        }
        await supervisor.checkAll()
      }
      const startupCheck = setTimeout(
        () =>
          void checkWhenSessionStoreOpen().catch((error: unknown) =>
            console.warn('[workstreams] startup supervision check failed', error)
          ),
        STARTUP_CHECK_DELAY_MS
      )
      startupCheck.unref()
      return {
        decisions,
        supervisor,
        fenceOrchestratorMailbox: (runId) => {
          runtime.getOrchestrationDb().fenceUnacknowledgedMailboxDeliveries(`run:${runId}`)
        },
        oldestUnreadStageSignalAt: (runId) => oldestUnreadStageSignalAt(runtime, runId),
        retireWithdrawnAsks: (workstream, withdrawn) => {
          for (const gone of withdrawn) {
            if (gone.askId !== null) {
              registry.cancel(gone.askId, 'interrupt')
            }
            decisions.asks.retireNotice(workstream, workstream.id, gone)
          }
        },
        dismissNotification: (notificationId) => dismissNotification(runtime, notificationId)
      }
    }
  }
}
