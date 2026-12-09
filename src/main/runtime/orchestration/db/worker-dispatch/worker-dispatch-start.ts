import type { DispatchContextRow, TaskRow, WorkerDispatchRow } from '../../types'
import { OrchestrationError } from '../../orchestration-error'
import { ensureMutationReceiptCapacity } from '../../mutation-receipt-capacity'
import { CURRENT_CONTRACT_VERSION } from '../contract-constants'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { insertStartingDispatchContextRow } from '../dispatch-row-writer'
import {
  assertWorkstreamWorkerCapacity,
  recordedCreatorIdentity,
  type DispatchCreator
} from '../dispatch-depth'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { taskNotFoundError, taskNotStartableError } from '../../task-dispatch-refusal'

export function requireRetryableWorkerDispatch(
  db: OrchestrationDb,
  task: TaskRow,
  retryOf: string
): DispatchContextRow {
  const prior = db.getDispatchContextById(retryOf)
  if (prior?.task_id === task.id && prior.status === 'circuit_broken') {
    throw taskNotStartableError(
      db,
      `Task ${task.id} failed ${prior.failure_count} times, so Quirky will not retry it again (last error: ${prior.last_failure ?? 'unknown'}). Report the failure to the user instead of retrying.`,
      task,
      retryOf,
      prior.failure_count
    )
  }
  const priorWorker = db.getWorkerDispatch(retryOf)
  // A context-only Dispatch has no worker row: settlement is on the Dispatch itself.
  const priorSettled = priorWorker
    ? ['failed', 'stopped', 'abandoned'].includes(priorWorker.state)
    : prior?.status === 'failed'
  if (
    !prior ||
    prior.task_id !== task.id ||
    !priorSettled ||
    !['failed', 'blocked'].includes(task.status) ||
    db.getDispatchContext(task.id)?.id !== prior.id
  ) {
    throw taskNotStartableError(
      db,
      `Task ${task.id} cannot retry from Dispatch ${retryOf}.`,
      task,
      retryOf
    )
  }
  return prior
}

export function createStartingWorkerDispatch(
  this: OrchestrationDb,
  params: {
    taskId?: string
    taskSpec?: string
    taskRunId?: string
    taskCreatedByTerminalHandle?: string
    taskCreatedByPaneKey?: string
    taskCreatedByProcessIncarnation?: string
    taskCreatedByRunGeneration?: number
    taskTitle?: string
    taskDeps?: string[]
    taskParentId?: string
    startOptions: unknown
    launchTokenHash?: string
    retryOf?: string
    followUpOf?: string
    runtimeEpoch?: string
    federation?: {
      environmentId: string
      environmentName: string
      peerFingerprint: string
      protocolVersion: number
    }
    mutationReceipt?: {
      callerFingerprint: string
      requestId: string
      method: string
      payloadHash: string
    }
    /** Who is dispatching, for nesting depth. Required so a new caller must decide. */
    creator: DispatchCreator
    maxDepth: number
    /** A worker's own Dispatch that authorized this helper; it must still be the creator here. */
    requiredCreatorDispatchId?: string
  }
): { dispatch: DispatchContextRow; worker: WorkerDispatchRow; task: TaskRow } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    if (params.mutationReceipt) {
      const receipt = params.mutationReceipt
      const existing = this.getMutationReceipt(receipt.callerFingerprint, receipt.requestId)
      if (existing) {
        if (existing.method !== receipt.method || existing.payload_hash !== receipt.payloadHash) {
          throw new OrchestrationError(
            'request_mismatch',
            `Mutation request ${receipt.requestId} was already used with different input.`
          )
        }
        throw new OrchestrationError(
          'operation_unknown',
          `Mutation ${receipt.requestId} already has a durable acceptance record.`
        )
      }
      ensureMutationReceiptCapacity(this.db)
      this.db
        .prepare(
          `INSERT INTO mutation_receipts (
             caller_fingerprint, request_id, method, payload_hash, state
           ) VALUES (?, ?, ?, ?, 'pending')`
        )
        .run(receipt.callerFingerprint, receipt.requestId, receipt.method, receipt.payloadHash)
    }
    const task = params.taskId
      ? this.getTask(params.taskId)
      : params.taskSpec
        ? this.createTask({
            spec: params.taskSpec,
            taskTitle: params.taskTitle,
            deps: params.taskDeps,
            parentId: params.taskParentId,
            createdByTerminalHandle: params.taskCreatedByTerminalHandle,
            createdByPaneKey: params.taskCreatedByPaneKey,
            createdByProcessIncarnation: params.taskCreatedByProcessIncarnation,
            createdByRunGeneration: params.taskCreatedByRunGeneration,
            runId: params.taskRunId
          })
        : undefined
    if (!task) {
      // Why: `--spec` creates the Task inline, so a missing row here always names an explicit id.
      const taskId = params.taskId ?? ''
      throw taskNotFoundError(`Task ${taskId} was not found.`, { taskId })
    }
    let priorFailures = 0
    if (params.retryOf) {
      // Only a retry chain inherits failures; a fresh start after a worker exit keeps its own count.
      priorFailures = requireRetryableWorkerDispatch(this, task, params.retryOf).failure_count
    } else if (task.status !== 'ready') {
      throw taskNotStartableError(
        this,
        `Task ${task.id} is ${task.status}; only a ready Task can start.`,
        task
      )
    }

    const id = generateId('ctx')
    const creatorDispatchId = this.resolveCreatorDispatchId(params.creator)
    if (
      params.requiredCreatorDispatchId !== undefined &&
      creatorDispatchId !== params.requiredCreatorDispatchId
    ) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Dispatch ${params.requiredCreatorDispatchId} is no longer this caller's active work, so it cannot start a helper.`,
        { effectsApplied: false }
      )
    }
    if (params.followUpOf) {
      const previous = this.getDispatchContextById(params.followUpOf)
      const worker = this.getWorkerDispatch(params.followUpOf)
      if (
        !previous ||
        !worker ||
        previous.run_id !== task.run_id ||
        previous.creator_dispatch_id !== creatorDispatchId ||
        ['pending', 'dispatched'].includes(previous.status) ||
        this.db
          .prepare('SELECT 1 FROM dispatch_contexts WHERE follow_up_of = ?')
          .get(params.followUpOf)
      ) {
        throw new OrchestrationError(
          'dispatch_inactive',
          'The worker cannot start another follow-up from this Dispatch.',
          { effectsApplied: false }
        )
      }
    }
    if (creatorDispatchId) {
      const creator = this.getWorkerDispatch(creatorDispatchId)
      if (creator && ['stopping', 'stop_unknown', 'stopped'].includes(creator.state)) {
        throw new OrchestrationError('consumer_fenced', 'A stopped worker cannot start a helper.', {
          effectsApplied: false
        })
      }
    }
    if (params.mutationReceipt) {
      this.db
        .prepare(
          `UPDATE mutation_receipts
           SET receipt = ?, updated_at = datetime('now')
           WHERE caller_fingerprint = ? AND request_id = ? AND state = 'pending'`
        )
        .run(
          JSON.stringify({ accepted: { taskId: task.id, dispatchId: id } }),
          params.mutationReceipt.callerFingerprint,
          params.mutationReceipt.requestId
        )
    }
    // inside this write transaction, so two concurrent starts cannot both take the last slot
    assertWorkstreamWorkerCapacity(this, task.run_id, { helper: creatorDispatchId !== null })
    insertStartingDispatchContextRow(this.db, {
      id,
      runId: task.run_id,
      taskId: task.id,
      contractVersion: CURRENT_CONTRACT_VERSION,
      launchTokenHash: params.launchTokenHash ?? null,
      depth: this.resolveChildDispatchDepth(params.creator, params.maxDepth),
      retryOfDispatchId: params.retryOf ?? null,
      priorFailures,
      creatorDispatchId,
      ...recordedCreatorIdentity(params.creator)
    })
    if (params.followUpOf) {
      this.db
        .prepare('UPDATE dispatch_contexts SET follow_up_of = ? WHERE id = ?')
        .run(params.followUpOf, id)
    }
    this.db
      .prepare(
        `INSERT INTO worker_dispatches (
           dispatch_id, runtime_epoch, state, stage, start_options
         ) VALUES (?, ?, 'starting', 'accepted', ?)`
      )
      .run(id, params.runtimeEpoch ?? null, JSON.stringify(params.startOptions))
    if (params.federation) {
      this.db
        .prepare(
          `INSERT INTO federated_dispatches (
             dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
           ) VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          id,
          params.federation.environmentId,
          params.federation.environmentName,
          params.federation.peerFingerprint,
          params.federation.protocolVersion
        )
    }
    transitionLifecycleWithDb(this.db, {
      entity: 'task',
      id: task.id,
      from: params.retryOf ? ['failed', 'blocked'] : 'ready',
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
    this.db.exec('COMMIT')
    this.hasAnyDispatchContextsCache = true
    return {
      dispatch: this.getDispatchContextById(id) as DispatchContextRow,
      worker: this.getWorkerDispatch(id) as WorkerDispatchRow,
      task: this.getTask(task.id) as TaskRow
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export type WorkerDispatchStartMethods = {
  createStartingWorkerDispatch: typeof createStartingWorkerDispatch
}

export function attachWorkerDispatchStart(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createStartingWorkerDispatch
  })
}
