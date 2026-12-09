import type { OrchestrationDb } from './db'
import type { DispatchContextRow, MessageRow, MessageType } from './types'

/**
 * Reports about the worker's own task; gates and handoffs stay with the Run's coordinator. A
 * helper's heartbeats go to the Run too, so they never fill its creator's check batches.
 */
export function isDispatchReportType(type: MessageType | undefined): boolean {
  return type === undefined || type === 'worker_done' || type === 'escalation' || type === 'status'
}

/**
 * Files a status copy of a helper's escalation with its Run, because the Run's coordinator and the
 * workstream supervisor read only the Run's mailbox, never the creator's. A status, so the copy
 * fails no Dispatch and asks the coordinator to act on nothing the creator already owns.
 */
export function copyHelperEscalationToRun(
  db: OrchestrationDb,
  escalation: MessageRow
): MessageRow | undefined {
  if (escalation.type !== 'escalation' || !escalation.to_handle.startsWith('dispatch:')) {
    return undefined
  }
  return db.insertMessage({
    from: escalation.from_handle,
    to: `run:${escalation.run_id}`,
    subject: `Helper escalation sent to ${escalation.to_handle}: ${escalation.subject}`,
    body: escalation.body,
    type: 'status',
    priority: escalation.priority,
    threadId: escalation.thread_id ?? undefined,
    payload: JSON.stringify({ copyOf: escalation.id }),
    senderPaneKey: escalation.sender_pane_key ?? undefined,
    runId: escalation.run_id
  })
}

/** The live Dispatch that started this one in the same Run: the worker it reports to. */
export function activeCreatorDispatch(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>
): DispatchContextRow | undefined {
  const creator = dispatch.creator_dispatch_id
    ? db.getDispatchContextById(dispatch.creator_dispatch_id)
    : undefined
  return creator &&
    creator.run_id === dispatch.run_id &&
    (creator.status === 'pending' || creator.status === 'dispatched')
    ? creator
    : undefined
}

/**
 * Where a Dispatch's reports go: the worker that started it while that worker is still on its
 * own task, otherwise the Run. Derived on every send, so a helper whose creator settled reports
 * to the Run without anything being rewritten.
 */
export function dispatchReportMailbox(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>
): string {
  const creator = activeCreatorDispatch(db, dispatch)
  return creator ? `dispatch:${creator.id}` : `run:${dispatch.run_id}`
}
