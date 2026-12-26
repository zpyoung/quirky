import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { carryOpenQuestions } from './workstream-decision-dispatch'
import { retireClosedConsultations, retireCloseRequests } from './workstream-decision-withdrawal'
import { memberProjectKey, workspaceIdentity } from './member-project'
import type { WorkstreamMember, WorkstreamRecord } from './workstream-types'

/** Attaches a workspace and records its workers without launching or taking ownership of either. */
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
    workers?: { sessionId: string; agent: string; model?: string | null; startedAt?: string }[]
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
    const existing = ws.members.find((m) => m.workspaceId === input.workspaceId)
    if (existing && existing.hostId !== input.hostId) {
      return {
        ok: false as const,
        code: 'host_mismatch',
        reason: 'Member belongs to another host.'
      }
    }
    const memberKey = existing?.memberKey ?? `attached:${ws.members.length}:${input.workspaceId}`
    for (const worker of input.workers ?? []) {
      const session = ws.sessions.find((s) => s.sessionId === worker.sessionId)
      if (session && (session.memberKey !== memberKey || session.role !== 'worker')) {
        return {
          ok: false as const,
          code: 'session_conflict',
          reason: `Session ${worker.sessionId} is already associated with another member or role.`
        }
      }
    }
    const workers = (input.workers ?? []).filter(
      (worker, index, all) =>
        !ws.sessions.some((s) => s.sessionId === worker.sessionId) &&
        all.findIndex((candidate) => candidate.sessionId === worker.sessionId) === index
    )
    const metadataChanged =
      existing &&
      ((input.repoId != null && input.repoId !== existing.repoId) ||
        (input.branch != null && input.branch !== existing.branch))
    if (existing && workers.length === 0 && !metadataChanged) {
      return { ok: true as const, workstream: ws }
    }
    if (!db.claimWorkspace(input.workspaceId, ws.id, ws.projectKey, now)) {
      return {
        ok: false as const,
        code: 'workspace_claimed',
        reason: `Workspace ${input.workspaceId} is already active in another workstream.`
      }
    }
    if (!existing) {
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
    } else if (metadataChanged) {
      existing.repoId = input.repoId ?? existing.repoId
      existing.branch = input.branch ?? existing.branch
      ws.membershipRevision += 1
    }
    for (const worker of workers) {
      ws.sessions.push({
        sessionId: worker.sessionId,
        role: 'worker',
        memberKey,
        hostId: input.hostId,
        agent: worker.agent,
        model: worker.model ?? null,
        startedAt: worker.startedAt ?? new Date(now).toISOString(),
        stoppedAt: null
      })
    }
    ws.revision += 1
    ws.updatedAt = now
    db.updateWorkstreamCas(ws, input.expectedRevision)
    if (!existing || metadataChanged) {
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
    }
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
  ports: {
    workspaces?: Pick<Context['workspaces'], 'inspect'>
    projects?: Pick<Context['projects'], 'catalog'>
  },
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
  const { projects, workspaces } = ports
  const catalog = await projects?.catalog()
  const validMembers: WorkstreamMember[] = []
  for (const member of existing.members) {
    if (!workspaces) {
      validMembers.push(member)
      continue
    }
    const listed = member.isFolder
      ? catalog?.folders.some((folder) => folder.id === workspaceIdentity(member.workspaceId))
      : catalog?.worktrees.some(
          (tree) => workspaceIdentity(tree.id) === workspaceIdentity(member.workspaceId)
        )
    const projectKey = memberProjectKey(catalog, existing.projectKey, member)
    if (!projectKey) {
      if (listed) {
        validMembers.push(member)
      }
      continue
    }
    try {
      const inspected = await workspaces.inspect({
        projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId
      })
      if (inspected.exists) {
        validMembers.push(member)
      }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'scope_denied') {
        throw error
      }
      if (listed) {
        validMembers.push(member)
      }
    }
  }
  const now = nowMs()
  return db.transaction(() => {
    const ws = db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
    }
    if (ws.revision !== existing.revision) {
      return {
        ok: false as const,
        code: 'stale_revision',
        reason: 'Workstream changed while reopening.'
      }
    }
    for (const member of validMembers) {
      const holder = db.findActiveWorkspaceHolder(member.workspaceId)
      if (holder && holder.id !== ws.id) {
        return {
          ok: false as const,
          code: 'workspace_claimed',
          reason: `Workspace ${member.workspaceId} is claimed by ${holder.name} (${holder.id}).`
        }
      }
    }
    for (const member of validMembers) {
      if (!db.claimWorkspace(member.workspaceId, ws.id, ws.projectKey, now)) {
        throw new Error('Workspace claim changed while reopening.')
      }
    }
    for (const member of ws.members) {
      if (!validMembers.some((valid) => valid.memberKey === member.memberKey)) {
        db.releaseWorkspaceClaim(member.workspaceId, ws.id)
      }
    }
    const prevRev = ws.revision
    retireClosedConsultations(ws, now)
    retireCloseRequests(ws, now, 'The workstream was reopened after this was asked.')
    ws.status = 'active'
    ws.stopReason = null
    ws.archivedAt = null
    ws.lifecycleEpoch += 1
    carryOpenQuestions(ws)
    ws.membershipRevision += 1
    ws.revision += 1
    const completedAutomatically = ws.activity.findLast((item) => item.kind === 'lifecycle')
      ?.payload?.completion
    if (!completedAutomatically) {
      ws.orchestratorSessionId = null
      ws.liaisonSessionId = null
    } else if (ws.summary) {
      ws.summary = {
        ...ws.summary,
        version: ws.summary.version + 1,
        stand: 'Reopened for more work.',
        next: 'Update the tasks or continue with the coordinator.',
        reason: 'owner_reopened',
        updatedBy: 'owner',
        updatedAt: now
      }
    }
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
