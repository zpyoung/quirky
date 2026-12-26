import type { WorkstreamsDb } from '../store/workstreams-db'
import type { ClosePorts } from './workstream-close'
import { checkApprovedCheckout, isCheckoutGone } from './workstream-close-assessment'
import type { WorkstreamCloseRequest, WorkstreamMember } from './workstream-types'

type RemovalPorts = Pick<ClosePorts, 'workspaces' | 'projects'>

/** The receipt that says a close deleted this checkout. */
export function removalReceiptId(closeOperationId: string, memberKey: string): string {
  return `${closeOperationId}:rm:${memberKey}`
}

/**
 * Deletes one checkout once. For an approved request it is compared with what the owner approved
 * first. Throws when a later try may still succeed.
 */
export async function removeCheckout(
  db: WorkstreamsDb,
  ports: RemovalPorts,
  nowMs: () => number,
  input: {
    receiptId: string
    projectKey: string
    member: WorkstreamMember
    checkedHeadOid: string | null | undefined
    approved: WorkstreamCloseRequest | undefined
  }
): Promise<{ status: 'removed' } | { status: 'refused'; reason: string }> {
  const { receiptId, projectKey, member } = input
  const { workspaces } = ports
  if (!workspaces || db.getReceipt(projectKey, receiptId)) {
    return { status: 'removed' }
  }
  const removed = { status: 'removed' as const }
  const save = (id: string, kind: string, result: unknown) =>
    db.saveReceipt(projectKey, id, kind, result, nowMs())
  let expectedHeadOid = input.checkedHeadOid
  let started = false
  if (input.approved) {
    started = db.getReceipt(projectKey, `${receiptId}:started`) !== null
    if (started && (await isCheckoutGone(ports, member))) {
      save(receiptId, 'close.removeWorktree', removed)
      return removed
    }
    const checked = await checkApprovedCheckout(ports, projectKey, member, input.approved)
    if (checked.problem !== null) {
      if (started) {
        // the host may still be deleting it, which reads as a changed checkout
        throw new Error(checked.problem)
      }
      return { status: 'refused', reason: checked.problem }
    }
    expectedHeadOid = checked.now.headOid
    save(`${receiptId}:started`, 'close.removeWorktree.started', {})
  }
  const result = await workspaces.removeWorktree({
    operationId: receiptId,
    projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId,
    expectedHeadOid: expectedHeadOid ?? undefined
  })
  if (result.status === 'removed') {
    save(receiptId, 'close.removeWorktree', result)
  } else if (started) {
    throw new Error(result.reason)
  }
  return result
}
