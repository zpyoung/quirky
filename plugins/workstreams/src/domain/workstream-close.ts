import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { isCoordinatorStarting } from './coordinator-launch'
import { withdrawDecisionGenerations } from './workstream-decision-dispatch'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import type {
  ClosePreviewMemberAssessment,
  ClosePreviewRecord,
  WorkstreamRecord
} from './workstream-types'

const CLOSE_PREVIEW_TTL_MS = 5 * 60 * 1000

export type ClosePorts = {
  workspaces?: Context['workspaces']
  sessions?: Context['sessions']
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
      reason: string
    }

function assessMember(
  member: WorkstreamRecord['members'][number],
  inspected: Awaited<ReturnType<Context['workspaces']['inspect']>> | null
): ClosePreviewMemberAssessment {
  if (member.kind === 'attached') {
    return {
      memberKey: member.memberKey,
      workspaceId: member.workspaceId,
      hostId: member.hostId,
      kind: member.kind,
      label: member.label,
      exists: inspected?.exists ?? true,
      reachable: inspected?.reachable ?? true,
      dirty: inspected?.dirty ?? null,
      unpushedCommits: inspected?.unpushedCommits ?? null,
      merged: inspected?.merged ?? null,
      activeSessions: inspected?.activeSessions ?? 0,
      headOid: inspected?.headOid ?? null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Attached workspaces can only be detached, never deleted.'
    }
  }
  if (!inspected || !inspected.reachable) {
    return {
      memberKey: member.memberKey,
      workspaceId: member.workspaceId,
      hostId: member.hostId,
      kind: member.kind,
      label: member.label,
      exists: inspected?.exists ?? false,
      reachable: false,
      dirty: null,
      unpushedCommits: null,
      merged: null,
      activeSessions: 0,
      headOid: null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Host unreachable or state unknown; unsafe to delete.'
    }
  }
  if (member.kind === 'home') {
    return {
      memberKey: member.memberKey,
      workspaceId: member.workspaceId,
      hostId: member.hostId,
      kind: member.kind,
      label: member.label,
      exists: inspected.exists,
      reachable: true,
      dirty: null,
      unpushedCommits: null,
      merged: null,
      activeSessions: inspected.activeSessions,
      headOid: null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Home folder is preserved for archive documents and search.'
    }
  }
  const clean = inspected.dirty === false
  const pushed = inspected.unpushedCommits === 0
  const merged = inspected.merged === true
  const quiet = inspected.activeSessions === 0
  const safePreselect = clean && pushed && merged && quiet
  const reasons: string[] = []
  if (inspected.dirty !== false) {
    reasons.push(inspected.dirty === true ? 'uncommitted changes' : 'dirty state unknown')
  }
  if (inspected.unpushedCommits !== 0) {
    reasons.push(
      inspected.unpushedCommits === null
        ? 'push state unknown'
        : `${inspected.unpushedCommits} unpushed commits`
    )
  }
  if (inspected.merged !== true) {
    reasons.push(inspected.merged === false ? 'not merged' : 'merge state unknown')
  }
  if (!quiet) {
    reasons.push(`${inspected.activeSessions} active sessions`)
  }
  return {
    memberKey: member.memberKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId,
    kind: member.kind,
    label: member.label,
    exists: inspected.exists,
    reachable: true,
    dirty: inspected.dirty,
    unpushedCommits: inspected.unpushedCommits,
    merged: inspected.merged,
    activeSessions: inspected.activeSessions,
    headOid: inspected.headOid,
    canRemove: inspected.exists && clean && quiet,
    preselectedRemove: safePreselect,
    safetyReason: safePreselect
      ? 'Clean, pushed, merged owned worktree.'
      : `Keep by default: ${reasons.join(', ')}.`
  }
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
      const inspected = this.ports.workspaces
        ? await this.ports.workspaces
            .inspect({
              projectKey: ws.projectKey,
              workspaceId: member.workspaceId,
              hostId: member.hostId
            })
            .catch(() => null)
        : null
      members.push(assessMember(member, inspected))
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

  async commit(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    previewId: string
    removeMemberKeys: string[]
    allowActiveLeaseForce?: boolean
  }): Promise<CloseCommitOutcome> {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return prior.result as CloseCommitOutcome
    }
    await this.ports.applyAcceptedAnswers?.(input.projectKey)
    const now = this.nowMs()
    const preview = this.db.getClosePreview(input.projectKey, input.previewId)
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws || !preview || preview.workstreamId !== ws.id) {
      return {
        status: 'refused',
        code: 'not_found',
        reason: 'Workstream or close preview not found.'
      }
    }
    if (now > preview.expiresAt) {
      return {
        status: 'refused',
        code: 'preview_expired',
        reason: 'Close preview expired; generate a fresh preview.'
      }
    }
    if (
      ws.revision !== preview.revision ||
      ws.membershipRevision !== preview.membershipRevision ||
      ws.lifecycleEpoch !== preview.lifecycleEpoch
    ) {
      return {
        status: 'refused',
        code: 'preview_stale',
        reason: 'Workstream changed since close preview; generate a fresh preview.'
      }
    }

    const activeLease = this.db.getActiveLeaseForScope(ws.id, now)
    if (activeLease && !input.allowActiveLeaseForce) {
      return {
        status: 'refused',
        code: 'active_lease',
        reason: `Active consumer lease ${activeLease.leaseId} (${activeLease.consumerPluginKey}) is still running.`
      }
    }

    // its session isn't recorded yet, so close could not stop it.
    if (isCoordinatorStarting(ws.id)) {
      return {
        status: 'refused',
        code: 'coordinator_starting',
        reason: 'The agent is still starting. Nothing was closed. Try again in a moment.'
      }
    }

    const removeSet = new Set(input.removeMemberKeys)
    // Validate requested removals against ownership & fresh Git evidence before touching anything.
    const freshAssessments = new Map<string, ClosePreviewMemberAssessment>()
    for (const member of ws.members) {
      if (removeSet.has(member.memberKey) && member.kind !== 'owned') {
        return {
          status: 'refused',
          code: 'cannot_remove_attached',
          reason: `Member ${member.memberKey} (${member.kind}) cannot be deleted; attached/home workspaces are preserved.`
        }
      }
      if (removeSet.has(member.memberKey) && this.ports.workspaces) {
        const inspected = await this.ports.workspaces
          .inspect({
            projectKey: ws.projectKey,
            workspaceId: member.workspaceId,
            hostId: member.hostId
          })
          .catch(() => null)
        const assessed = assessMember(member, inspected)
        freshAssessments.set(member.memberKey, assessed)
        const previewMember = preview.members.find((m) => m.memberKey === member.memberKey)
        if (!assessed.canRemove || previewMember?.headOid !== assessed.headOid) {
          return {
            status: 'refused',
            code: 'unsafe_removal',
            reason: `Git evidence changed or is unsafe for ${member.memberKey}: ${assessed.safetyReason}`
          }
        }
      }
    }

    // Fence new starts by marking workstream closing and emitting scope.closed.
    const closingRev = ws.revision
    ws.status = 'closing'
    ws.revision += 1
    ws.updatedAt = now
    if (!this.db.updateWorkstreamCas(ws, closingRev)) {
      return {
        status: 'refused',
        code: 'preview_stale',
        reason: 'Workstream changed while checking close safety; generate a fresh preview.'
      }
    }

    // Withdraw pending owner approvals & stop active sessions.
    for (const dec of ws.decisions) {
      if (dec.state !== 'settled' && this.ports.ownerApprovals) {
        await withdrawDecisionGenerations(
          this.db,
          this.ports.ownerApprovals,
          ws.projectKey,
          dec,
          this.nowMs
        )
        dec.withdrawnByCloseAt = now
      }
    }
    for (const sess of ws.sessions) {
      if (!sess.stoppedAt && this.ports.sessions) {
        await this.ports.sessions.stop({
          operationId: `${input.operationId}:stop:${sess.sessionId}`,
          projectKey: ws.projectKey,
          sessionId: sess.sessionId
        })
        sess.stoppedAt = new Date(now).toISOString()
      }
    }
    ws.orchestratorSessionId = null
    ws.liaisonSessionId = null

    const resources: CloseCommitResourceResult[] = []
    let hadFailure = false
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
      const removeOpKey = `${input.operationId}:rm:${member.memberKey}`
      const alreadyDone = this.db.getReceipt(ws.projectKey, removeOpKey)
      if (alreadyDone) {
        removedKeys.add(member.memberKey)
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'removed'
        })
        continue
      }
      if (!this.ports.workspaces) {
        removedKeys.add(member.memberKey)
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'removed'
        })
        continue
      }
      const assessed = freshAssessments.get(member.memberKey)
      const removed = await this.ports.workspaces.removeWorktree({
        operationId: removeOpKey,
        projectKey: ws.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId,
        expectedHeadOid: assessed?.headOid ?? undefined
      })
      if (removed.status === 'removed') {
        this.db.saveReceipt(ws.projectKey, removeOpKey, 'close.removeWorktree', removed, now)
        removedKeys.add(member.memberKey)
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'removed'
        })
      } else {
        hadFailure = true
        resources.push({
          memberKey: member.memberKey,
          workspaceId: member.workspaceId,
          action: 'failed',
          reason: removed.reason
        })
      }
    }

    // Record per-resource progress; only archive after all required removals succeed.
    for (const k of removedKeys) {
      const orig = preview.members.find((m) => m.memberKey === k)
      if (orig) {
        this.db.releaseWorkspaceClaim(orig.workspaceId, ws.id)
      }
    }
    if (hadFailure) {
      const reason = 'Partial close failure: retry close after resolving failed worktree removals.'
      const stopped = this.db.transaction(() =>
        this.saveClosed(ws, removedKeys, (latest) => {
          latest.status = 'stopped'
          latest.stopReason = reason
        })
      )
      return { status: 'partial_failure', workstream: stopped, resources, reason }
    }

    const archived = this.db.transaction(() => {
      this.db.releaseAllClaimsForWorkstream(ws.id)
      const archivedAt = this.nowMs()
      const saved = this.saveClosed(ws, removedKeys, (latest) => {
        latest.status = 'archived'
        latest.archivedAt = archivedAt
        latest.activity.push({
          id: `act_${randomUUID().slice(0, 8)}`,
          kind: 'lifecycle',
          actor: 'owner',
          summary: 'Workstream safely closed and archived',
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

  /**
   * Adds what the close did to the latest record, keeping whatever was saved while it ran. Call it
   * inside a transaction, so nothing lands between its read and write.
   */
  private saveClosed(
    closing: WorkstreamRecord,
    removedKeys: ReadonlySet<string>,
    finish: (latest: WorkstreamRecord) => void
  ): WorkstreamRecord {
    const latest = this.db.getWorkstream(closing.projectKey, closing.id)
    if (!latest) {
      throw new Error('Workstream disappeared while closing.')
    }
    const prevRev = latest.revision
    latest.members = latest.members.filter((member) => !removedKeys.has(member.memberKey))
    for (const session of latest.sessions) {
      session.stoppedAt ??=
        closing.sessions.find((old) => old.sessionId === session.sessionId)?.stoppedAt ?? null
    }
    latest.orchestratorSessionId = null
    latest.liaisonSessionId = null
    for (const decision of latest.decisions) {
      if (decision.state !== 'settled') {
        decision.withdrawnByCloseAt ??= closing.decisions.find(
          (old) => old.id === decision.id
        )?.withdrawnByCloseAt
      }
    }
    finish(latest)
    latest.revision += 1
    latest.updatedAt = this.nowMs()
    if (!this.db.updateWorkstreamCas(latest, prevRev)) {
      throw new Error('Workstream changed while saving the close.')
    }
    return latest
  }
}
