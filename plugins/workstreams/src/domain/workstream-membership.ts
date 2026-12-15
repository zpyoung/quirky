import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamMember, WorkstreamRecord } from './workstream-types'

export function attachWorkstreamMember(
  db: WorkstreamsDb,
  nowMs: () => number,
  input: {
    projectKey: string
    workstreamId: string
    expectedRevision: number
    workspaceId: string
    hostId: string
    label: string
    isFolder: boolean
    repoId?: string | null
    branch?: string | null
  }
): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
  const now = nowMs()
  return db.transaction(() => {
    const ws = db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
    }
    if (ws.restricted) {
      return {
        ok: false as const,
        code: 'expansion_forbidden',
        reason: 'Restricted scopes cannot expand membership.'
      }
    }
    if (ws.status !== 'active' && ws.status !== 'stopped') {
      return { ok: false as const, code: 'not_active', reason: 'Workstream is not open.' }
    }
    if (ws.revision !== input.expectedRevision) {
      return { ok: false as const, code: 'stale_revision', reason: 'Workstream revision mismatch.' }
    }
    if (ws.members.some((m) => m.workspaceId === input.workspaceId)) {
      return { ok: true as const, workstream: ws }
    }
    if (!db.claimWorkspace(input.workspaceId, ws.id, ws.projectKey, now)) {
      return {
        ok: false as const,
        code: 'workspace_claimed',
        reason: `Workspace ${input.workspaceId} is already active in another workstream.`
      }
    }
    const memberKey = `attached:${ws.members.length}:${input.workspaceId}`
    ws.members.push({
      memberKey,
      kind: 'attached',
      workspaceId: input.workspaceId,
      hostId: input.hostId,
      repoId: input.repoId ?? null,
      branch: input.branch ?? null,
      label: input.label,
      isFolder: input.isFolder,
      attachedAt: now,
      createdByOpId: null
    })
    ws.membershipRevision += 1
    ws.revision += 1
    ws.updatedAt = now
    db.updateWorkstreamCas(ws, input.expectedRevision)
    db.appendScopeEvent(
      ws.projectKey,
      ws.id,
      {
        eventId: `ev_${randomUUID().slice(0, 10)}`,
        scopeId: ws.id,
        lifecycleEpoch: ws.lifecycleEpoch,
        membershipRevision: ws.membershipRevision,
        at: new Date(now).toISOString(),
        kind: 'scope.member.changed',
        memberKey
      },
      now
    )
    return { ok: true as const, workstream: ws }
  })
}

export function detachWorkstreamMember(
  db: WorkstreamsDb,
  nowMs: () => number,
  input: {
    projectKey: string
    workstreamId: string
    expectedRevision: number
    memberKey: string
  }
): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
  const now = nowMs()
  return db.transaction(() => {
    const ws = db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
    }
    if (ws.revision !== input.expectedRevision) {
      return { ok: false as const, code: 'stale_revision', reason: 'Workstream revision mismatch.' }
    }
    const member = ws.members.find((m) => m.memberKey === input.memberKey)
    if (!member) {
      return { ok: false as const, code: 'member_not_found', reason: 'Member not found.' }
    }
    if (member.kind === 'home') {
      return {
        ok: false as const,
        code: 'cannot_detach_home',
        reason: 'Cannot detach home workspace.'
      }
    }
    ws.members = ws.members.filter((m) => m.memberKey !== input.memberKey)
    db.releaseWorkspaceClaim(member.workspaceId, ws.id)
    ws.membershipRevision += 1
    ws.revision += 1
    ws.updatedAt = now
    db.updateWorkstreamCas(ws, input.expectedRevision)
    db.appendScopeEvent(
      ws.projectKey,
      ws.id,
      {
        eventId: `ev_${randomUUID().slice(0, 10)}`,
        scopeId: ws.id,
        lifecycleEpoch: ws.lifecycleEpoch,
        membershipRevision: ws.membershipRevision,
        at: new Date(now).toISOString(),
        kind: 'scope.member.removed',
        memberKey: input.memberKey,
        workspaceId:
          member.workspaceId.startsWith('worktree:') || member.workspaceId.startsWith('folder:')
            ? member.workspaceId
            : `${member.isFolder ? 'folder' : 'worktree'}:${member.workspaceId}`
      },
      now
    )
    return { ok: true as const, workstream: ws }
  })
}

export async function reopenWorkstreamRecord(
  db: WorkstreamsDb,
  workspaces: Context['workspaces'] | undefined,
  nowMs: () => number,
  input: { projectKey: string; workstreamId: string }
): Promise<
  { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string }
> {
  const existing = db.getWorkstream(input.projectKey, input.workstreamId)
  if (!existing) {
    return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
  }
  if (existing.restricted) {
    return {
      ok: false,
      code: 'cannot_reopen_restricted',
      reason: 'Restricted scopes cannot reopen.'
    }
  }
  if (existing.status !== 'archived' && existing.status !== 'stopped') {
    return {
      ok: false,
      code: 'not_reopenable',
      reason: `Workstream is already ${existing.status}.`
    }
  }
  const validMembers: WorkstreamMember[] = []
  for (const member of existing.members) {
    if (!workspaces) {
      validMembers.push(member)
      continue
    }
    const inspected = await workspaces.inspect({
      projectKey: existing.projectKey,
      workspaceId: member.workspaceId,
      hostId: member.hostId
    })
    if (inspected.exists) {
      validMembers.push(member)
    }
  }
  const now = nowMs()
  return db.transaction(() => {
    const ws = db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
    }
    for (const m of validMembers) {
      if (!db.claimWorkspace(m.workspaceId, ws.id, ws.projectKey, now)) {
        return {
          ok: false as const,
          code: 'workspace_claimed',
          reason: `Workspace ${m.workspaceId} is claimed by another active workstream.`
        }
      }
    }
    const prevRev = ws.revision
    ws.members = validMembers
    ws.status = 'active'
    ws.stopReason = null
    ws.archivedAt = null
    ws.lifecycleEpoch += 1
    ws.membershipRevision += 1
    ws.revision += 1
    ws.orchestratorSessionId = null
    ws.liaisonSessionId = null
    ws.orchestratorRestartCount = 0
    ws.updatedAt = now
    ws.activity.push({
      id: `act_${randomUUID().slice(0, 8)}`,
      kind: 'lifecycle',
      actor: 'owner',
      summary: `Reopened workstream at epoch ${ws.lifecycleEpoch}`,
      payload: null,
      createdAt: now
    })
    db.updateWorkstreamCas(ws, prevRev)
    db.appendScopeEvent(
      ws.projectKey,
      ws.id,
      {
        eventId: `ev_${randomUUID().slice(0, 10)}`,
        scopeId: ws.id,
        lifecycleEpoch: ws.lifecycleEpoch,
        membershipRevision: ws.membershipRevision,
        at: new Date(now).toISOString(),
        kind: 'scope.reopened'
      },
      now
    )
    return { ok: true as const, workstream: ws }
  })
}
