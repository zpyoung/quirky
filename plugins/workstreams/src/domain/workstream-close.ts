import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { isCoordinatorStarting } from './coordinator-launch'
import { removalReceiptId, removeCheckout } from './workstream-checkout-removal'
import { assessCloseMember, checkApprovedCheckout } from './workstream-close-assessment'
import { withdrawDecisionGenerations } from './workstream-decision-dispatch'
import { retireCloseRequests } from './workstream-decision-withdrawal'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import type {
  ClosePreviewMemberAssessment,
  ClosePreviewRecord,
  WorkstreamCloseRequest,
  WorkstreamRecord
} from './workstream-types'

const CLOSE_PREVIEW_TTL_MS = 5 * 60 * 1000

export type ClosePorts = {
  workspaces?: Context['workspaces']
  sessions?: Context['sessions']
  /** Tells a checkout that is gone from one that can't be read, when a close was approved. */
  projects?: Pick<Context['projects'], 'catalog'>
  ownerApprovals?: Context['ownerApprovals']
  /** Saves the answers the host already accepted, which a close would otherwise drop. */
  applyAcceptedAnswers?: (projectKey: string) => Promise<void>
}

export type CloseCommitResourceResult = {
  memberKey: string
  workspaceId: string
  action: 'removed' | 'detached' | 'kept' | 'failed'
  reason?: string
}

export type CloseCommitOutcome =
  | {
      status: 'archived'
      workstream: WorkstreamRecord
      resources: CloseCommitResourceResult[]
    }
  | {
      status: 'partial_failure'
      workstream: WorkstreamRecord
      resources: CloseCommitResourceResult[]
      reason: string
    }
  | {
      status: 'refused'
      code:
        | 'not_found'
        | 'preview_expired'
        | 'preview_stale'
        | 'unsafe_removal'
        | 'active_lease'
        | 'coordinator_starting'
        | 'cannot_remove_attached'
        | 'close_in_progress'
        | 'approval_changed'
      reason: string
    }

type CloseRefusal = Extract<CloseCommitOutcome, { status: 'refused' }>

type CloseTarget = { projectKey: string; workstreamId: string }

type CloseInput = CloseTarget & {
  operationId: string
  removeMemberKeys: string[]
  /** The request the owner approved. Each checkout is compared with it right before deletion. */
  approved?: { decisionId: string; request: WorkstreamCloseRequest }
  /** Starts no further stop or deletion after this time; throws `ClosePaused` instead. */
  deadline?: number
}

/** The close ran out of time and stays at `closing`, for `resume` to go on with. */
export class ClosePaused extends Error {
  constructor(
    /** False when nothing was withdrawn, stopped or deleted before time ran out. */
    readonly progressed: boolean
  ) {
    super('Quirky ran out of time before it could go on.')
  }
}

const closesInFlight = new Set<string>()

/** A close outlives the call that started it, so another call must not start on the same workstream. */
export function isCloseInFlight(workstreamId: string): boolean {
  return closesInFlight.has(workstreamId)
}

function refused(code: CloseRefusal['code'], reason: string): CloseRefusal {
  return { status: 'refused', code, reason }
}

function sameMembers(ws: WorkstreamRecord, request: WorkstreamCloseRequest): boolean {
  const now = ws.members.map((member) => member.memberKey).toSorted()
  return JSON.stringify(now) === JSON.stringify(request.memberKeys.toSorted())
}

/** Implements two-phase safe close (preview + commit), re-checking every Git/lease invariant before deletion. */
export class WorkstreamClose {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly ports: ClosePorts,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  private memberDigest(ws: WorkstreamRecord, assessments: ClosePreviewMemberAssessment[]): string {
    return sha256Hex(
      JSON.stringify({
        revision: ws.revision,
        membershipRevision: ws.membershipRevision,
        lifecycleEpoch: ws.lifecycleEpoch,
        members: assessments.map((m) => ({
          memberKey: m.memberKey,
          workspaceId: m.workspaceId,
          headOid: m.headOid,
          dirty: m.dirty,
          unpushedCommits: m.unpushedCommits,
          merged: m.merged,
          activeSessions: m.activeSessions
        }))
      })
    )
  }

  async preview(input: {
    projectKey: string
    workstreamId: string
  }): Promise<
    { ok: true; preview: ClosePreviewRecord } | { ok: false; code: string; reason: string }
  > {
    await this.ports.applyAcceptedAnswers?.(input.projectKey)
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
    }
    const members: ClosePreviewMemberAssessment[] = []
    for (const member of ws.members) {
      members.push(await assessCloseMember(this.ports.workspaces, ws.projectKey, member))
    }
    const now = this.nowMs()
    const preview: ClosePreviewRecord = {
      previewId: `cp_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      workstreamId: ws.id,
      projectKey: ws.projectKey,
      revision: ws.revision,
      membershipRevision: ws.membershipRevision,
      lifecycleEpoch: ws.lifecycleEpoch,
      memberDigest: this.memberDigest(ws, members),
      members,
      createdAt: now,
      expiresAt: now + CLOSE_PREVIEW_TTL_MS
    }
    this.db.saveClosePreview(preview)
    return { ok: true, preview }
  }

  /**
   * Everything a close checks before it changes anything. Throws while an approved checkout can't be
   * read.
   */
  async check(
    input: CloseTarget & {
      previewId: string
      removeMemberKeys: string[]
      allowActiveLeaseForce?: boolean
      approved?: CloseInput['approved']
    }
  ): Promise<
    | { status: 'ready'; ws: WorkstreamRecord; members: ClosePreviewMemberAssessment[] }
    | CloseRefusal
  > {
    const now = this.nowMs()
    const preview = this.db.getClosePreview(input.projectKey, input.previewId)
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws || !preview || preview.workstreamId !== ws.id) {
      return refused('not_found', 'Workstream or close preview not found.')
    }
    if (now > preview.expiresAt) {
      return refused('preview_expired', 'Close preview expired; generate a fresh preview.')
    }
    if (
      ws.revision !== preview.revision ||
      ws.membershipRevision !== preview.membershipRevision ||
      ws.lifecycleEpoch !== preview.lifecycleEpoch
    ) {
      return refused(
        'preview_stale',
        'Workstream changed since close preview; generate a fresh preview.'
      )
    }
    const request = input.approved?.request
    if (request && !sameMembers(ws, request)) {
      return refused(
        'approval_changed',
        "The workstream's members changed after the owner was asked."
      )
    }

    const activeLease = this.db.getActiveLeaseForScope(ws.id, now)
    if (activeLease && !input.allowActiveLeaseForce) {
      return refused(
        'active_lease',
        `Active consumer lease ${activeLease.leaseId} (${activeLease.consumerPluginKey}) is still running.`
      )
    }

    // its session isn't recorded yet, so close could not stop it.
    if (isCoordinatorStarting(ws.id)) {
      return refused(
        'coordinator_starting',
        'The agent is still starting. Nothing was closed. Try again in a moment.'
      )
    }

    // Validate requested removals against ownership & fresh Git evidence before touching anything.
    const removeSet = new Set(input.removeMemberKeys)
    const members = new Map(preview.members.map((member) => [member.memberKey, member]))
    for (const member of ws.members) {
      if (!removeSet.has(member.memberKey)) {
        continue
      }
      if (member.kind !== 'owned') {
        return refused(
          'cannot_remove_attached',
          `Member ${member.memberKey} (${member.kind}) cannot be deleted; attached/home workspaces are preserved.`
        )
      }
      if (request) {
        const compared = await checkApprovedCheckout(this.ports, ws.projectKey, member, request)
        if (compared.problem !== null) {
          return refused('approval_changed', compared.problem)
        }
        members.set(member.memberKey, compared.now)
      } else if (this.ports.workspaces) {
        const assessed = await assessCloseMember(this.ports.workspaces, ws.projectKey, member)
        if (!assessed.canRemove || members.get(member.memberKey)?.headOid !== assessed.headOid) {
          return refused(
            'unsafe_removal',
            `Git evidence changed or is unsafe for ${member.memberKey}: ${assessed.safetyReason}`
          )
        }
        members.set(member.memberKey, assessed)
      }
    }
    return { status: 'ready', ws, members: [...members.values()] }
  }

  async commit(
    input: CloseInput & { previewId: string; allowActiveLeaseForce?: boolean }
  ): Promise<CloseCommitOutcome> {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return prior.result as CloseCommitOutcome
    }
    return this.alone(input.workstreamId, async () => {
      await this.ports.applyAcceptedAnswers?.(input.projectKey)
      const checked = await this.check(input)
      if (checked.status === 'refused') {
        return checked
      }
      const { ws, members } = checked

      // Fence new starts by marking workstream closing and emitting scope.closed.
      const closingRev = ws.revision
      ws.status = 'closing'
      ws.closingOperationId = input.operationId
      ws.revision += 1
      ws.updatedAt = this.nowMs()
      if (!this.db.updateWorkstreamCas(ws, closingRev)) {
        return refused(
          'preview_stale',
          'Workstream changed while checking close safety; generate a fresh preview.'
        )
      }
      return this.finish(input, ws, new Map(members.map((member) => [member.memberKey, member])))
    })
  }

  /** Goes on with a close a crash or an error left at `closing`. */
  async resume(input: CloseInput): Promise<CloseCommitOutcome> {
    return this.alone(input.workstreamId, async () => {
      const ws = this.closingRecord(input)
      return ws
        ? this.finish(input, ws, new Map())
        : refused('preview_stale', 'Another close took over.')
    })
  }

  /** Leaves a close that keeps failing at `stopped`, so you can close or reopen the workstream. */
  abandon(input: CloseInput, reason: string): void {
    const ws = this.closingRecord(input)
    if (!ws || isCloseInFlight(ws.id)) {
      return
    }
    const removed = new Set(
      input.removeMemberKeys.filter((key) =>
        this.db.getReceipt(ws.projectKey, removalReceiptId(input.operationId, key))
      )
    )
    this.db.transaction(() => this.saveStopped(input, ws, removed, reason))
  }

  private closingRecord(input: CloseInput): WorkstreamRecord | null {
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    return ws?.status === 'closing' && ws.closingOperationId === input.operationId ? ws : null
  }

  private async alone(
    workstreamId: string,
    close: () => Promise<CloseCommitOutcome>
  ): Promise<CloseCommitOutcome> {
    if (closesInFlight.has(workstreamId)) {
      return refused('close_in_progress', 'This workstream is already being closed.')
    }
    closesInFlight.add(workstreamId)
    try {
      return await close()
    } finally {
      closesInFlight.delete(workstreamId)
    }
  }

  private async finish(
    input: CloseInput,
    ws: WorkstreamRecord,
    checked: ReadonlyMap<string, ClosePreviewMemberAssessment>
  ): Promise<CloseCommitOutcome> {
    const now = this.nowMs()
    const removeSet = new Set(input.removeMemberKeys)
    let progressed = false
    const pauseAfterDeadline = () => {
      if (input.deadline !== undefined && this.nowMs() >= input.deadline) {
        throw new ClosePaused(progressed)
      }
    }

    // Withdraw pending owner approvals & stop active sessions.
    for (const dec of ws.decisions) {
      if (dec.state !== 'settled' && this.ports.ownerApprovals) {
        pauseAfterDeadline()
        await withdrawDecisionGenerations(
          this.db,
          this.ports.ownerApprovals,
          ws.projectKey,
          dec,
          this.nowMs
        )
        this.saveProgress(ws, ({ decisions }) => {
          const saved = decisions.find((entry) => entry.id === dec.id && entry.state !== 'settled')
          if (saved) {
            saved.withdrawnByCloseAt ??= now
          }
        })
        progressed ||= dec.withdrawnByCloseAt === undefined
      }
    }
    for (const sess of ws.sessions) {
      if (!sess.stoppedAt && this.ports.sessions) {
        pauseAfterDeadline()
        await this.ports.sessions.stop({
          operationId: `${input.operationId}:stop:${sess.sessionId}`,
          projectKey: ws.projectKey,
          sessionId: sess.sessionId
        })
        this.saveProgress(ws, ({ sessions }) => {
          const saved = sessions.find((entry) => entry.sessionId === sess.sessionId)
          if (saved) {
            saved.stoppedAt ??= new Date(now).toISOString()
          }
        })
        progressed = true
      }
    }

    const resources: CloseCommitResourceResult[] = []
    const failures: string[] = []
    const removedKeys = new Set<string>()
    for (const member of ws.members) {
      if (!removeSet.has(member.memberKey)) {
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: member.kind === 'attached' ? 'detached' : 'kept'
        })
        continue
      }
      pauseAfterDeadline()
      const receiptId = removalReceiptId(input.operationId, member.memberKey)
      const removedBefore = this.db.getReceipt(ws.projectKey, receiptId) !== null
      const removal = await removeCheckout(this.db, this.ports, this.nowMs, {
        receiptId,
        projectKey: ws.projectKey,
        member,
        checkedHeadOid: checked.get(member.memberKey)?.headOid,
        approved: input.approved?.request
      })
      progressed ||= !removedBefore
      if (removal.status === 'removed') {
        removedKeys.add(member.memberKey)
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'removed'
        })
      } else {
        failures.push(removal.reason)
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'failed',
          reason: removal.reason
        })
      }
    }

    // Record per-resource progress; only archive after all required removals succeed.
    if (failures.length > 0) {
      const reason = 'Partial close failure: retry close after resolving failed worktree removals.'
      const stopped = this.db.transaction(() =>
        this.saveStopped(input, ws, removedKeys, reason, failures.join(' '))
      )
      return { status: 'partial_failure', workstream: stopped, resources, reason }
    }

    const archived = this.db.transaction(() => {
      this.db.releaseAllClaimsForWorkstream(ws.id)
      const archivedAt = this.nowMs()
      const saved = this.saveClosed(input, ws, removedKeys, 'closed', null, (latest) => {
        latest.status = 'archived'
        latest.archivedAt = archivedAt
        latest.activity.push({
          id: `act_${randomUUID().slice(0, 8)}`,
          kind: 'lifecycle',
          actor: 'owner',
          summary: input.approved
            ? "Workstream closed and archived after the owner approved a paired agent's request"
            : 'Workstream safely closed and archived',
          payload: { removed: [...removedKeys] },
          createdAt: archivedAt
        })
      })
      this.db.appendScopeEvent(
        ws.projectKey,
        ws.id,
        {
          eventId: `ev_${randomUUID().slice(0, 10)}`,
          scopeId: ws.id,
          lifecycleEpoch: saved.lifecycleEpoch,
          membershipRevision: saved.membershipRevision,
          at: new Date(archivedAt).toISOString(),
          kind: 'scope.closed',
          reason: 'closed_by_owner'
        },
        archivedAt
      )
      return saved
    })

    const outcome: CloseCommitOutcome = { status: 'archived', workstream: archived, resources }
    this.db.saveReceipt(ws.projectKey, input.operationId, 'close.commit', outcome, this.nowMs())
    return outcome
  }

  /** Saved step by step, so a later try, or giving up, knows what this one did. */
  private saveProgress(
    closing: WorkstreamRecord,
    change: (latest: WorkstreamRecord) => void
  ): void {
    this.db.transaction(() => {
      const latest = this.db.getWorkstream(closing.projectKey, closing.id)
      if (!latest) {
        throw new Error('Workstream disappeared while closing.')
      }
      const revision = latest.revision
      change(latest)
      latest.revision += 1
      latest.updatedAt = this.nowMs()
      this.db.updateWorkstreamCas(latest, revision)
    })
  }

  private saveStopped(
    input: CloseInput,
    ws: WorkstreamRecord,
    removedKeys: ReadonlySet<string>,
    stopReason: string,
    detail = stopReason
  ): WorkstreamRecord {
    for (const member of ws.members) {
      if (removedKeys.has(member.memberKey)) {
        this.db.releaseWorkspaceClaim(member.workspaceId, ws.id)
      }
    }
    return this.saveClosed(input, ws, removedKeys, 'partly_closed', detail, (latest) => {
      latest.status = 'stopped'
      latest.stopReason = stopReason
    })
  }

  /**
   * Adds what the close did to the latest record, keeping whatever was saved while it ran. Call it
   * inside a transaction, so nothing lands between its read and write.
   */
  private saveClosed(
    input: CloseInput,
    closing: WorkstreamRecord,
    removedKeys: ReadonlySet<string>,
    state: 'closed' | 'partly_closed',
    reason: string | null,
    finish: (latest: WorkstreamRecord) => void
  ): WorkstreamRecord {
    const latest = this.db.getWorkstream(closing.projectKey, closing.id)
    if (!latest) {
      throw new Error('Workstream disappeared while closing.')
    }
    const prevRev = latest.revision
    latest.members = latest.members.filter((member) => !removedKeys.has(member.memberKey))
    latest.orchestratorSessionId = null
    latest.liaisonSessionId = null
    const decisionId = input.approved?.decisionId
    retireCloseRequests(
      latest,
      this.nowMs(),
      state === 'closed'
        ? 'The workstream was closed another way first.'
        : "Another close stopped the workstream but couldn't finish.",
      decisionId
    )
    const run = latest.decisions.find((entry) => entry.id === decisionId)?.closeRequest?.run
    if (run) {
      run.state = state
      run.reason = reason
    }
    delete latest.closingOperationId
    finish(latest)
    latest.revision += 1
    latest.updatedAt = this.nowMs()
    if (!this.db.updateWorkstreamCas(latest, prevRev)) {
      throw new Error('Workstream changed while saving the close.')
    }
    return latest
  }
}
