import type { WorkstreamsDb } from '../store/workstreams-db'
import { workspaceIdentity } from './member-project'
import type { ClosePorts } from './workstream-close'
import { approvedCheckoutProblem, assessCloseMember } from './workstream-close-assessment'
import type { WorkstreamCloseRequest, WorkstreamMember } from './workstream-types'

type RemovalPorts = Pick<ClosePorts, 'workspaces' | 'projects'>

/** Whether an earlier try already deleted this checkout. Throws while that can't be told. */
async function wasRemoved(
  projects: RemovalPorts['projects'],
  member: WorkstreamMember
): Promise<boolean> {
  const catalog = await projects?.catalog()
  if (!catalog?.repos.some((repo) => repo.id === member.repoId)) {
    throw new Error(`Quirky couldn't tell whether "${member.label}" was deleted.`)
  }
  const id = workspaceIdentity(member.workspaceId)
  return !catalog.worktrees.some((worktree) => workspaceIdentity(worktree.id) === id)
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
    const approved = input.approved.checkouts.find((entry) => entry.memberKey === member.memberKey)
    if (!approved) {
      return { status: 'refused', reason: 'The owner did not approve deleting this checkout.' }
    }
    started = db.getReceipt(projectKey, `${receiptId}:started`) !== null
    if (started && (await wasRemoved(ports.projects, member))) {
      save(receiptId, 'close.removeWorktree', removed)
      return removed
    }
    const now = await assessCloseMember(workspaces, projectKey, member)
    const problem = approvedCheckoutProblem(approved, now)
    if (problem) {
      if (started) {
        // the host may still be deleting it, which reads as a changed checkout
        throw new Error(problem)
      }
      return { status: 'refused', reason: problem }
    }
    expectedHeadOid = approved.headOid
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
