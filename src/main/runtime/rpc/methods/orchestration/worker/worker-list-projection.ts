import {
  ORCHESTRATION_FLEET_PAGE_MAX,
  projectOrchestrationFleet,
  type FleetDurableWorker,
  type OrchestrationFleetWorker
} from '../../../../../../shared/orchestration-fleet-projection'
import { resolveFleetWorkerOutcome } from '../../../../../../shared/orchestration-fleet-outcome-resolution'
import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalListState
} from '../../../../orchestration/worker-terminal-ownership'
import type { OrchestrationDb } from '../../../../orchestration/db'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { QuirkySessionId } from '../../../../../../shared/quirky-session-address'
import {
  chatAssigneeSessionId,
  type ChatAssigneeObservation
} from '../../../../orchestration/chat-assignee'
import {
  applyFederatedFleetObservations,
  readFederatedFleetSnapshots,
  refreshFleetWorkerVerdict
} from '../federation/federated-fleet-snapshot'
import { chatAssigneeObserver } from './session-worker-observation'
import { readWorkerStall } from '../../../../orchestration/worker-stall'

export type WorkerListPageParams = {
  run?: string
  terminalState?: WorkerTerminalListState
  includeRemote?: boolean
  paginate?: boolean
}

export function projectWorkerFleet(args: {
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>
  attentionFacts: ReturnType<OrchestrationDb['getWorkerAttentionFactsForDispatches']>
  statuses: Parameters<typeof projectOrchestrationFleet>[0]['statuses']
  limit: number
  now: number
  db?: OrchestrationDb
  completeProjection?: boolean
  /** A chat assignee's verdict; no agent-status row names a chat, so its reach stands in. */
  observeChat?: (sessionId: QuirkySessionId) => ChatAssigneeObservation
}) {
  const workers: FleetDurableWorker[] = args.rows.map((row) => {
    return {
      ...row,
      outcome: resolveFleetWorkerOutcome({
        attemptOutcome: args.attentionFacts.get(row.dispatchId)?.outcome ?? 'outcome_unknown',
        workerState: row.workerState,
        dispatchStatus: row.dispatchStatus
      }),
      resource: row.resource
        ? {
            id: row.resource.id,
            ownerDispatchId: row.resource.owner_dispatch_id,
            worktreeId: row.resource.worktree_id,
            paneKey: row.resource.pane_key,
            processIncarnation: row.resource.process_incarnation,
            endpointId: row.resource.endpoint_id,
            endpointIncarnation: row.resource.endpoint_incarnation,
            hostScope: row.resource.host_scope,
            ownershipState: row.resource.ownership_state,
            releaseState: row.resource.release_state,
            autoReleaseAt: liveWorkerTerminalAutoReleaseAt(row.resource),
            updatedAt: row.resource.updated_at
          }
        : null
    }
  })
  const durable = new Map(workers.map((worker) => [worker.dispatchId, worker]))
  if (!args.completeProjection) {
    const fleet = {
      ...projectOrchestrationFleet({
        workers,
        statuses: args.statuses,
        limit: args.limit,
        now: args.now
      }),
      durable
    }
    applyWorkerActivity(fleet, args.observeChat, args.now, args.db)
    return fleet
  }

  const projections: ReturnType<typeof projectOrchestrationFleet>['workers'] = []
  for (let offset = 0; offset < workers.length; offset += ORCHESTRATION_FLEET_PAGE_MAX) {
    projections.push(
      ...projectOrchestrationFleet({
        workers: workers.slice(offset, offset + ORCHESTRATION_FLEET_PAGE_MAX),
        statuses: args.statuses,
        limit: ORCHESTRATION_FLEET_PAGE_MAX,
        now: args.now
      }).workers
    )
  }
  const fleet = {
    workers: projections,
    page: { limit: workers.length, total: workers.length, hasMore: false, nextCursor: null },
    durable
  }
  applyWorkerActivity(fleet, args.observeChat, args.now, args.db)
  return fleet
}

function applyWorkerActivity(
  fleet: { workers: OrchestrationFleetWorker[]; durable: ReadonlyMap<string, FleetDurableWorker> },
  observeChat: ((sessionId: QuirkySessionId) => ChatAssigneeObservation) | undefined,
  now: number,
  db: OrchestrationDb | undefined
): void {
  for (const worker of fleet.workers) {
    const stall = db ? readWorkerStall(db, worker.dispatchId) : undefined
    if (stall) {
      worker.stage.activity = 'stalled'
      worker.stalledSince = stall.since
    }
    const chat = chatAssigneeSessionId(fleet.durable.get(worker.dispatchId)?.agentTerminalHandle)
    // A durable death certificate (a stop, a release) outranks a read of the records.
    if (!chat || !observeChat || worker.liveness.verdict === 'exited') {
      continue
    }
    const observed = observeChat(chat)
    worker.liveness =
      observed.status === 'live'
        ? { verdict: 'live', observedAt: now, source: 'execution_host' }
        : observed.status === 'exited'
          ? { verdict: 'exited', source: 'execution_host' }
          : { verdict: 'unverifiable', reason: 'host_unavailable' }
    worker.evidence.liveStatus = observed.status === 'live' ? 'fresh' : 'unavailable'
    worker.evidence.lastObservedAt = observed.status === 'live' ? now : null
    refreshFleetWorkerVerdict(worker, fleet.durable)
  }
}

export async function projectWorkerListFleet(
  runtime: QuirkyRuntimeService,
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>,
  options: {
    limit: number
    completeProjection?: boolean
    includeRemote?: boolean
    attentionFacts?: ReturnType<OrchestrationDb['getWorkerAttentionFactsForDispatches']>
  }
) {
  const db = runtime.getOrchestrationDb()
  const now = Date.now()
  const dispatchIds = rows.map((row) => row.dispatchId)
  const fleet = projectWorkerFleet({
    rows,
    db,
    attentionFacts:
      options.attentionFacts ?? db.getWorkerAttentionFactsForDispatches(dispatchIds, now),
    statuses: runtime.getOrchestrationFleetAgentStatusSnapshot(),
    limit: options.limit,
    now,
    completeProjection: options.completeProjection,
    observeChat: await chatAssigneeObserver(runtime, db, rows)
  })
  const federated = options.includeRemote
    ? await readFederatedFleetSnapshots({ runtime, db, dispatchIds })
    : null
  if (federated) {
    applyFederatedFleetObservations(fleet, federated, fleet.durable)
  }
  return { ...fleet, hostErrors: federated?.errors ?? [] }
}
