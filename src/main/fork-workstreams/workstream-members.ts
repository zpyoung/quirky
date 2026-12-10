import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { allocateWorkstreamBranch } from '../../shared/fork-workstreams/workstream-branch-allocation'
import type {
  Member,
  Workstream,
  WorkstreamActor
} from '../../shared/fork-workstreams/workstream-types'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '../../shared/workspace-scope'
import type { WorkstreamWorkerHooks } from '../runtime/orchestration/workstream-worker-hooks'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { copyFileIntoWorkspace } from './workstream-attach-file'
import { describeDiscardedChanges } from './workstream-close'
import { workstreamError } from './workstream-escalation-port'
import { RemovalEvidenceCaptures } from './workstream-removal-evidence'
import { holdsWorkspace, type WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'

const BRANCH_RESERVATION_TTL_MS = 10 * 60 * 1000

/** A branch handed out by `allocateBranch` whose worktree has not been registered yet. */
type BranchReservation = { branch: string; repoIdentity: string; at: number }

type MemberTarget = { hostId: string; workspaceKey: WorkspaceKey }

function sameMember(member: Member, hostId: string, workspaceKey: string): boolean {
  return member.hostId === hostId && member.workspaceKey === workspaceKey
}

/** Whether a branch is the branch base itself or one of the `-N` siblings allocation hands out. */
function isOnBranchBase(branchBase: string, branch: string): boolean {
  if (branchBase.length === 0) {
    return false
  }
  if (branch === branchBase) {
    return true
  }
  return branch.startsWith(`${branchBase}-`) && /^\d+$/.test(branch.slice(branchBase.length + 1))
}

function branchSuffix(branchBase: string, branch: string): number | null {
  if (branch === branchBase) {
    return null
  }
  const parsed = Number.parseInt(branch.slice(branchBase.length + 1), 10)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Who is in a workstream: attach and detach, the branch each new owned worktree gets, and the
 * hooks the orchestration runtime calls. Branch reservations close the gap between handing a
 * branch to a worker start and that start registering its worktree, so overlapping starts in one
 * repo never share a branch.
 */
export class WorkstreamMembers {
  private readonly reservations = new Map<string, BranchReservation[]>()
  private readonly removalCaptures = new RemovalEvidenceCaptures(() => this.book.now().getTime())

  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly ports: WorkstreamPorts,
    private readonly onOneOffWorktreeRemoved?: (workstreamId: string) => void
  ) {}

  /** Refuses a worker session that does not run in one of this workstream's members. */
  async assertWorkerMember(id: string, workerSessionId: string): Promise<Member> {
    const record = this.book.requireActive(id)
    const workspace = await this.ports.sessionWorkspace(workerSessionId)
    const member = workspace
      ? record.members.find(
          (entry) =>
            entry.hostId === workspace.hostId && entry.workspaceKey === workspace.workspaceKey
        )
      : undefined
    if (!member) {
      throw workstreamError('worker_not_member', 'That worker is not in this workstream.')
    }
    return member
  }

  async attachFile(
    id: string,
    input: { workerSessionId: string; path: string }
  ): Promise<{ destinationPath: string }> {
    const member = await this.assertWorkerMember(id, input.workerSessionId)
    return copyFileIntoWorkspace({
      folderPath: this.book.require(id).home.folderPath,
      path: input.path,
      destination: await this.ports.attachDestination(member)
    })
  }

  attach(id: string, target: MemberTarget, actor: WorkstreamActor): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      if (holdsWorkspace(record, target)) {
        return structuredClone(record)
      }
      return this.book.claimWorkspace(target, async () => {
        const repoIdentity = await this.repoIdentityForKey(target)
        this.book.assertNotInOtherWorkstream(target, id)
        return this.book.commit(id, (draft) => {
          draft.members.push(this.newMember(target, 'attached', repoIdentity, null, actor))
          this.book.pushActivity(
            draft,
            'member-attached',
            `Attached ${target.workspaceKey}`,
            target.workspaceKey
          )
        })
      })
    })
  }

  detach(id: string, target: MemberTarget): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      const existing = record.members.find(
        (entry) => entry.hostId === target.hostId && entry.workspaceKey === target.workspaceKey
      )
      const updated = await this.book.commit(id, (draft) => {
        draft.members = draft.members.filter(
          (entry) => entry.hostId !== target.hostId || entry.workspaceKey !== target.workspaceKey
        )
        if (existing) {
          this.book.pushActivity(
            draft,
            'member-detached',
            `Detached ${target.workspaceKey}`,
            target.workspaceKey
          )
        }
      })
      if (existing?.ownership === 'owned') {
        await this.book.logLine(record, `Detached owned member ${target.workspaceKey}`)
      }
      return updated
    })
  }

  /**
   * Reads what a member's worktree holds just before it is removed by something other than a
   * close, so `noteWorktreeRemoved` can say what was discarded. Does nothing for a non-member or
   * a member on another host, since managed worktree removal only runs locally.
   */
  async captureRemovalEvidence(target: { worktreeId: string; hostId: string }): Promise<void> {
    if (target.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    const workspaceKey = worktreeWorkspaceKey(target.worktreeId)
    const member = this.activeHeldMember({ hostId: target.hostId, workspaceKey })
    if (!member) {
      return
    }
    const capture = this.removalCaptures.begin(target.hostId, workspaceKey)
    capture.evidence = await this.ports.readMemberEvidence(member).catch(() => null)
  }

  /**
   * Records a member's worktree that was removed outside a close, as when an orchestrator deletes
   * one it owns. A removal the close itself made has already dropped the member, so it is skipped.
   * `hostId` defaults to this machine, the only host a hostless removal event can come from. A
   * removal seen from another host's side has no discarded-change counts to report.
   */
  async noteWorktreeRemoved(
    worktreeId: string,
    hostId?: string,
    options: { changesUnknown?: boolean } = {}
  ): Promise<void> {
    const workspaceKey = worktreeWorkspaceKey(worktreeId)
    const removedFrom = hostId ?? LOCAL_EXECUTION_HOST_ID
    const capture = this.removalCaptures.find(workspaceKey, removedFrom)
    try {
      const holders = this.book
        .all()
        .filter(
          (record) =>
            record.archivedAt === null &&
            record.ownerHostId === this.book.hostId &&
            record.members.some((member) => sameMember(member, removedFrom, workspaceKey))
        )
      const endedOneOffs: string[] = []
      for (const holder of holders) {
        await this.book.serialize(holder.id, async () => {
          const record = this.book.require(holder.id)
          const member = record.members.find((entry) =>
            sameMember(entry, removedFrom, workspaceKey)
          )
          if (record.archivedAt !== null || !member) {
            return
          }
          const evidence =
            capture?.evidence ??
            (options.changesUnknown
              ? null
              : await this.ports.readMemberEvidence(member).catch(() => null))
          const note = options.changesUnknown
            ? ' (discarded changes unknown)'
            : describeDiscardedChanges(evidence)
          const summary = `Removed ${workspaceKey}${note}`
          await this.book.commit(record.id, (draft) => {
            draft.members = draft.members.filter(
              (entry) => !sameMember(entry, removedFrom, workspaceKey)
            )
            this.book.pushActivity(draft, 'worktree-removed', summary, workspaceKey)
          })
          await this.book.logLine(record, summary)
          if (record.oneOff) {
            endedOneOffs.push(record.id)
          }
        })
      }
      // archiving takes the holder's lock again, so it runs once the lock above is released
      for (const id of endedOneOffs) {
        this.onOneOffWorktreeRemoved?.(id)
      }
    } finally {
      if (capture) {
        this.removalCaptures.discard(capture)
      }
    }
  }

  /** The branch the next owned worktree in this repo should use, held until it is registered. */
  allocateBranch(
    id: string,
    repo: { hostId: string; repoId: string }
  ): Promise<{ branch: string; suffix: number | null }> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      const repoIdentity = await this.ports.repoIdentity(repo)
      const pending = this.pendingReservations(id)
      const held = pending
        .filter((entry) => !record.members.some((member) => member.branch === entry.branch))
        .map((entry) => this.reservedMember(entry))
      const branch = allocateWorkstreamBranch({
        branchBase: record.branchBase,
        members: [...record.members, ...held],
        repoIdentity
      })
      this.reservations.set(id, [
        ...pending,
        { branch, repoIdentity, at: this.book.now().getTime() }
      ])
      return { branch, suffix: branchSuffix(record.branchBase, branch) }
    })
  }

  /** Records a worktree a worker start created as owned; the branch's reservation is consumed. */
  registerOwned(id: string, target: MemberTarget & { branch: string | null }): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      if (holdsWorkspace(record, target)) {
        return structuredClone(record)
      }
      return this.book.claimWorkspace(target, async () => {
        const reserved = target.branch
          ? this.pendingReservations(id).find((entry) => entry.branch === target.branch)
          : undefined
        const repoIdentity = reserved?.repoIdentity ?? (await this.repoIdentityForKey(target))
        this.book.assertNotInOtherWorkstream(target, id)
        this.reservations.set(
          id,
          (this.reservations.get(id) ?? []).filter((entry) => entry !== reserved)
        )
        return this.book.commit(id, (draft) => {
          draft.members.push(
            this.newMember(target, 'owned', repoIdentity, target.branch, 'orchestrator')
          )
          const where = target.branch ? ` on ${target.branch}` : ''
          this.book.pushActivity(
            draft,
            'worktree-created',
            `Created ${target.workspaceKey}${where}`,
            target.workspaceKey
          )
        })
      })
    })
  }

  isInsideWorkstream(
    workstreamId: string,
    target: { hostId: string; worktreeId: string; branch?: string }
  ): boolean {
    const record = this.book.all().find((entry) => entry.id === workstreamId)
    if (!record) {
      return false
    }
    const keys = new Set<string>([
      target.worktreeId,
      `worktree:${target.worktreeId}`,
      `folder:${target.worktreeId}`
    ])
    return (
      (record.home.hostId === target.hostId && keys.has(record.home.workspaceKey)) ||
      record.members.some(
        (member) => member.hostId === target.hostId && keys.has(member.workspaceKey)
      ) ||
      (target.branch !== undefined && isOnBranchBase(record.branchBase, target.branch))
    )
  }

  /**
   * The user's opt-in to unasked worker starts covers only worktrees of a repo the workstream
   * already holds a worktree in on that host, so it never reaches a repo the user never brought in.
   */
  approvesWorkerStartWithoutAsking(
    workstreamId: string,
    target: { hostId: string; worktreeId: string }
  ): boolean {
    const record = this.book.all().find((entry) => entry.id === workstreamId)
    if (!record || record.archivedAt !== null || record.settings.autoApproveWorkerStarts !== true) {
      return false
    }
    const targetRepoId = getRepoIdFromWorktreeId(target.worktreeId)
    return (
      targetRepoId !== target.worktreeId &&
      record.members.some((member) => {
        const scope = parseWorkspaceKey(member.workspaceKey)
        return (
          member.hostId === target.hostId &&
          scope?.type === 'worktree' &&
          getRepoIdFromWorktreeId(scope.worktreeId) === targetRepoId
        )
      })
    )
  }

  /** The port the orchestration runtime and public gate call, backed by these rules. */
  hooks(): Omit<WorkstreamWorkerHooks, 'onClientChatSend'> {
    return {
      workstreamForRun: (runId) => {
        const found = this.book.findByRun(runId)
        return found ? { workstreamId: found.id, workerCap: found.settings.workerCap } : null
      },
      workstreamForOrchestratorSession: (agentSessionId) => {
        const orchestrated = this.book.findByOrchestratorSession(agentSessionId)
        if (orchestrated) {
          return { workstreamId: orchestrated.id, role: 'orchestrator' }
        }
        const liaised = this.book
          .all()
          .find(
            (record) =>
              record.archivedAt === null && record.liaison?.agentSessionId === agentSessionId
          )
        return liaised ? { workstreamId: liaised.id, role: 'liaison' } : null
      },
      isLiaisonRun: (runId) => this.book.all().some((record) => record.liaison?.runId === runId),
      allocateBranch: async (workstreamId, repo) =>
        (await this.allocateBranch(workstreamId, repo)).branch,
      registerOwnedMember: async (workstreamId, member) => {
        await this.registerOwned(workstreamId, member)
      },
      isInsideWorkstream: (workstreamId, target) => this.isInsideWorkstream(workstreamId, target),
      approvesWorkerStartWithoutAsking: (workstreamId, target) =>
        this.approvesWorkerStartWithoutAsking(workstreamId, target)
    }
  }

  /** The repo identity behind a worktree key; folders and unreadable repos have none. */
  async repoIdentityForKey(target: MemberTarget): Promise<string | null> {
    const scope = parseWorkspaceKey(target.workspaceKey)
    if (scope?.type !== 'worktree') {
      return null
    }
    const repoId = getRepoIdFromWorktreeId(scope.worktreeId)
    return repoId
      ? this.ports.repoIdentity({ hostId: target.hostId, repoId }).catch(() => null)
      : null
  }

  private activeHeldMember(target: MemberTarget): Member | undefined {
    for (const record of this.book.all()) {
      if (record.archivedAt === null && record.ownerHostId === this.book.hostId) {
        const found = record.members.find((member) =>
          sameMember(member, target.hostId, target.workspaceKey)
        )
        if (found) {
          return found
        }
      }
    }
    return undefined
  }

  private newMember(
    target: MemberTarget,
    ownership: Member['ownership'],
    repoIdentity: string | null,
    branch: string | null,
    addedBy: WorkstreamActor
  ): Member {
    return {
      hostId: target.hostId,
      workspaceKey: target.workspaceKey,
      ownership,
      repoIdentity,
      branch,
      addedAt: this.book.now().toISOString(),
      addedBy
    }
  }

  private reservedMember(entry: BranchReservation): Member {
    return {
      hostId: this.book.hostId,
      workspaceKey: `worktree:reserved-${entry.branch}`,
      ownership: 'owned',
      repoIdentity: entry.repoIdentity,
      branch: entry.branch,
      addedAt: new Date(entry.at).toISOString(),
      addedBy: 'orchestrator'
    }
  }

  private pendingReservations(id: string): BranchReservation[] {
    const cutoff = this.book.now().getTime() - BRANCH_RESERVATION_TTL_MS
    const live = (this.reservations.get(id) ?? []).filter((entry) => entry.at >= cutoff)
    this.reservations.set(id, live)
    return live
  }
}
