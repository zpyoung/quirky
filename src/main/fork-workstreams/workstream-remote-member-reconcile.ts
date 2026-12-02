import { parseExecutionHostId } from '../../shared/execution-host'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { SupervisedWorkstreams } from './workstream-supervisor'

export const REMOTE_MEMBER_RECONCILE_MS = 60_000

type ReconcilerDeps = {
  service: Pick<SupervisedWorkstreams, 'noteWorktreeRemoved'>
  memberExists(member: Member): Promise<boolean | 'unverified'>
  isShuttingDown(): boolean
  now(): number
}

/**
 * A paired runtime's worktree removal never reaches this machine's removal observer, so members
 * on `runtime:` hosts are re-checked, at most once per `REMOTE_MEMBER_RECONCILE_MS`. Only a host
 * that confirms the worktree is gone detaches it; an unanswered check changes nothing.
 */
export class RemoteMemberReconciler {
  private lastRunAt: number | null = null
  private running = false

  constructor(private readonly deps: ReconcilerDeps) {}

  async reconcile(activeRecords: () => Promise<Workstream[]>): Promise<void> {
    const now = this.deps.now()
    if (
      this.running ||
      this.deps.isShuttingDown() ||
      (this.lastRunAt !== null && now - this.lastRunAt < REMOTE_MEMBER_RECONCILE_MS)
    ) {
      return
    }
    this.lastRunAt = now
    this.running = true
    try {
      for (const record of await activeRecords()) {
        for (const member of record.members) {
          await this.reconcileMember(member)
        }
      }
    } finally {
      this.running = false
    }
  }

  private async reconcileMember(member: Member): Promise<void> {
    const scope = parseWorkspaceKey(member.workspaceKey)
    if (scope?.type !== 'worktree' || parseExecutionHostId(member.hostId)?.kind !== 'runtime') {
      return
    }
    const present = await this.deps.memberExists(member).catch(() => 'unverified' as const)
    if (present !== false) {
      return
    }
    await this.deps.service
      .noteWorktreeRemoved(scope.worktreeId, member.hostId, { changesUnknown: true })
      .catch((error: unknown) =>
        console.warn('[workstreams] could not record a removed member', member.workspaceKey, error)
      )
  }
}
