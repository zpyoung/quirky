import type { OrchestrationDb } from '../orchestration-db'

const CAN_RESUME = "state IN ('ready', 'start_unknown') AND stage <> 'restart_resuming'"

export function claimWorkerRestartResume(
  db: OrchestrationDb,
  dispatchId: string,
  processIncarnation: string,
  runtimeEpoch: string
): boolean {
  return (
    db.db
      .prepare(
        `UPDATE worker_dispatches SET stage = 'restart_resuming', runtime_epoch = ?, updated_at = datetime('now')
     WHERE dispatch_id = ? AND ${CAN_RESUME}
     AND EXISTS (SELECT 1 FROM dispatch_contexts WHERE id = ? AND process_incarnation = ?
       AND status IN ('pending', 'dispatched') AND capability_revoked_at IS NULL)
     AND EXISTS (SELECT 1 FROM worker_terminal_resources WHERE owner_dispatch_id = ?
       AND process_incarnation = ? AND ownership_state = 'owned' AND release_state IN ('not_requested', 'retained'))`
      )
      .run(runtimeEpoch, dispatchId, dispatchId, processIncarnation, dispatchId, processIncarnation)
      .changes === 1
  )
}

export function rebindRestartedWorker(
  db: OrchestrationDb,
  args: {
    dispatchId: string
    runtimeEpoch: string
    oldIncarnation: string
    handle: string
    paneKey: string
    processIncarnation: string
    hostScope?: string
    launchTokenHash?: string
  }
): boolean {
  const { dispatchId, runtimeEpoch, oldIncarnation, handle, paneKey, processIncarnation } = args
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const worker = db.getWorkerDispatch(dispatchId)
    const context = db.getDispatchContextById(dispatchId)
    const owner = db.getWorkerTerminalResourceByOwner(dispatchId)
    const occupied = db.findActiveDispatchForAssignee(handle, paneKey)
    if (
      worker?.stage !== 'restart_resuming' ||
      worker.runtime_epoch !== runtimeEpoch ||
      !['ready', 'start_unknown'].includes(worker.state) ||
      context?.process_incarnation !== oldIncarnation ||
      context.capability_revoked_at ||
      !['pending', 'dispatched'].includes(context.status) ||
      owner?.ownership_state !== 'owned' ||
      owner.process_incarnation !== oldIncarnation ||
      (occupied && occupied.id !== dispatchId)
    ) {
      db.db.exec('ROLLBACK')
      return false
    }
    db.db
      .prepare(
        `UPDATE dispatch_contexts SET status = 'dispatched', assignee_handle = ?, assignee_pane_key = ?,
       process_incarnation = ?, host_scope = ?, launch_token_hash = ?, consumer_generation = consumer_generation + 1
       WHERE id = ?`
      )
      .run(
        handle,
        paneKey,
        processIncarnation,
        args.hostScope ?? null,
        args.launchTokenHash ?? null,
        dispatchId
      )
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET terminal_handle = ?, pane_key = ?, process_incarnation = ?,
       endpoint_id = ?, endpoint_incarnation = ?, host_scope = ?, updated_at = datetime('now') WHERE id = ?`
      )
      .run(
        handle,
        paneKey,
        processIncarnation,
        runtimeEpoch,
        processIncarnation,
        args.hostScope ?? null,
        owner.id
      )
    db.db
      .prepare(
        `UPDATE worker_dispatches SET agent_terminal_handle = ?, state = 'ready', stage = 'restart_resumed',
       updated_at = datetime('now') WHERE dispatch_id = ?`
      )
      .run(handle, dispatchId)
    db.fenceUnacknowledgedMailboxDeliveries(`dispatch:${dispatchId}`)
    db.db.exec('COMMIT')
    return true
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}
