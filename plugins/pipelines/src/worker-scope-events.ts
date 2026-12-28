import type { Context } from '@quirky/plugin-sdk'
import type { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunStore } from './engine/run-store'
import type { WorkstreamsScopePort } from './engine/scope-port'
import { finalizeTerminalRun } from './engine/stage-transitions'
import { primeStageSessionWaiting, tickStageSessionMonitors } from './engine/stage-session-monitor'
import {
  applySettledStageSessionDecision,
  createStageSessionSettlementReconciler,
  type StageSessionSettlementDeps
} from './engine/stage-session-settlement'
import type { WorkerObservationPort } from './engine/worker-observation-port'
import type { GateExecutionPorts } from './gates/gate-evaluator'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'

function boundedCleanup(scope: WorkstreamsScopePort, deadline: number): WorkstreamsScopePort {
  return {
    ...scope,
    // the report takes the smaller share, so a slow one can't leave the release unasked.
    report: (projectKey, request) =>
      withinScopeSyncDeadline(Date.now() + Math.min(1_000, (deadline - Date.now()) / 2), () =>
        scope.report(projectKey, request)
      ),
    release: (projectKey, request) =>
      withinScopeSyncDeadline(deadline, () => scope.release(projectKey, request))
  }
}

/** Delivers saved Workstream answers and lifecycle events without replaying the whole feed. */
export async function syncScopeEvents(
  projectKey: string,
  deps: {
    runs: PipelineRunStore
    engine: PipelineEngine
    scope: WorkstreamsScopePort
    /** Monitor ports; absent on older wiring, which skips timer ticks entirely. */
    gates?: GateExecutionPorts
    workerObservation?: WorkerObservationPort | null
    /** Background job ticks only: reads that sync answers never tick or settle sessions. */
    tickMonitors?: boolean
  },
  deadline: number
): Promise<void> {
  // half the time is for cleanup, and no one run gets all of it, so answers are still read.
  const cleanupDeadline = Date.now() + (deadline - Date.now()) / 2
  for (const run of deps.runs.listPendingFinalizations(projectKey)) {
    if (Date.now() >= cleanupDeadline) {
      break
    }
    await finalizeTerminalRun(
      boundedCleanup(deps.scope, Math.min(cleanupDeadline, Date.now() + 3_000)),
      run,
      deps.runs
    )
  }
  const settlement: StageSessionSettlementDeps | undefined =
    deps.tickMonitors && deps.workerObservation
      ? {
          runs: deps.runs,
          workerObservation: deps.workerObservation,
          launchStageWorker: (pk, input) => deps.engine.launchStageWorker(pk, input)
        }
      : undefined
  await afterEarlierDelivery(projectKey, deadline, () =>
    deliverScopeEvents(projectKey, { ...deps, settlement }, deadline)
  )
  // after the events, so answers and endings are already on the runs being timed.
  if (deps.tickMonitors && deps.workerObservation && deps.gates && Date.now() < deadline) {
    await tickStageSessionMonitors(
      {
        runs: deps.runs,
        scope: deps.scope,
        gates: deps.gates,
        workerObservation: deps.workerObservation,
        reconcileSettlements: settlement
          ? createStageSessionSettlementReconciler(settlement)
          : undefined
      },
      projectKey,
      deadline
    ).catch((error: unknown) => {
      console.error('Could not tick stage session monitors', projectKey, error)
    })
  }
}

// module-level because every command opens its own engine; two reading one page would apply it twice.
const deliveries = new Map<string, Promise<void>>()

async function afterEarlierDelivery(
  projectKey: string,
  deadline: number,
  deliver: () => Promise<void>
): Promise<void> {
  let earlier = deliveries.get(projectKey)
  while (earlier) {
    const delivery = earlier
    await withinScopeSyncDeadline(deadline, () => delivery.catch(() => undefined))
    earlier = deliveries.get(projectKey)
  }
  const delivery = deliver().finally(() => deliveries.delete(projectKey))
  deliveries.set(projectKey, delivery)
  await delivery
}

async function deliverScopeEvents(
  projectKey: string,
  deps: {
    runs: PipelineRunStore
    engine: PipelineEngine
    scope: WorkstreamsScopePort
    settlement?: StageSessionSettlementDeps
  },
  deadline: number
): Promise<void> {
  const operationId = 'scope-events'
  const kind = 'scope.events.cursor'
  let cursor =
    deps.runs.getReceipt<{ cursor: string }>(projectKey, operationId, kind)?.result?.cursor ??
    undefined
  while (Date.now() < deadline) {
    const previousCursor = cursor
    const page = await deps.scope.changes(projectKey, { cursor, limit: 100 })
    for (const event of page.events) {
      if (event.kind === 'scope.worker.waiting') {
        await primeStageSessionWaiting(deps.runs, projectKey, event).catch((error: unknown) => {
          console.error('Could not prime stage session waiting', projectKey, error)
        })
      }
      await deps.engine.handleScopeEvent(projectKey, event)
      if (event.kind === 'scope.decision.settled' && deps.settlement) {
        await applySettledStageSessionDecision(deps.settlement, projectKey, event).catch(
          (error: unknown) => {
            console.error('Could not apply stage session settlement', projectKey, error)
          }
        )
      }
      deps.runs.saveReceipt(
        projectKey,
        operationId,
        kind,
        'committed',
        {},
        { cursor: event.cursor },
        Date.now()
      )
      cursor = event.cursor
      if (Date.now() >= deadline) {
        return
      }
    }
    if (page.events.length === 0 || !page.cursor || page.cursor === previousCursor) {
      return
    }
    cursor = page.cursor
  }
}

/**
 * Applies saved Workstream answers before a run is read or advanced, so a caller just told its
 * answer was saved never sees the stage still waiting. A failed or slow sync is logged and the
 * caller answers from the saved run.
 */
export async function syncScopeEventsBeforeAnswer(
  context: Context,
  opened: OpenedPluginContext,
  projectKey: string,
  budgetMs = 5_000
): Promise<void> {
  const deadline = Date.now() + budgetMs
  const bounded: Context = {
    ...context,
    requests: {
      ...context.requests,
      send: (input) => withinScopeSyncDeadline(deadline, () => context.requests.send(input))
    }
  }
  try {
    const { runs } = opened
    const { engine, scope } = buildRuntimeCoordinators(bounded, opened)
    // reads never tick monitors or apply settlement side effects; the background job does.
    await syncScopeEvents(projectKey, { runs, engine, scope }, deadline)
  } catch (error) {
    console.error('Could not apply pipeline scope events before answering', projectKey, error)
  }
}
