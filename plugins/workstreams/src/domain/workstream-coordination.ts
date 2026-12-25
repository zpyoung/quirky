import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import {
  buildLiaisonPreamble,
  type TodoState,
  type TrackerLink,
  type WorkstreamRecord,
  type WorkstreamTodo
} from './workstream-types'

import { restartWorkstreamOrchestrator } from './workstream-orchestrator-restart'

export type CoordinationPorts = {
  workspaces?: Context['workspaces']
  sessions?: Context['sessions']
}

/** Owns todos, activity/milestones/logs, document handles/attachments, reports, directives, summaries, and bounded orchestrator/liaison supervision. */
export class WorkstreamCoordination {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly ports: CoordinationPorts,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  /** Links a verified issue reference without replacing a concurrent update. */
  setTracker(input: {
    projectKey: string
    workstreamId: string
    expectedRevision: number
    tracker: TrackerLink
    actor: string
  }): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (ws.revision !== input.expectedRevision) {
        return { ok: false as const, code: 'stale_revision', reason: 'Read the workstream again.' }
      }
      ws.tracker = input.tracker
      ws.revision += 1
      ws.updatedAt = this.nowMs()
      ws.activity.push({
        id: `act_${randomUUID().slice(0, 8)}`,
        kind: 'milestone',
        actor: input.actor,
        summary: `Linked issue ${input.tracker.id}`,
        payload: null,
        createdAt: ws.updatedAt
      })
      if (!this.db.updateWorkstreamCas(ws, input.expectedRevision)) {
        return { ok: false as const, code: 'stale_revision', reason: 'Read the workstream again.' }
      }
      return { ok: true as const, workstream: ws }
    })
  }

  addTodo(input: {
    projectKey: string
    workstreamId: string
    text: string
    actor?: string
  }):
    | { ok: true; todo: WorkstreamTodo; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws || ws.status === 'archived') {
        return { ok: false as const, code: 'not_active', reason: 'Workstream is not active.' }
      }
      const prevRev = ws.revision
      const todo: WorkstreamTodo = {
        id: `td_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
        text: input.text.trim(),
        state: 'open',
        ownerSessionId: null,
        position: ws.todos.length,
        createdAt: now,
        updatedAt: now
      }
      ws.todos.push(todo)
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, todo, workstream: ws }
    })
  }

  updateTodo(input: {
    projectKey: string
    workstreamId: string
    todoId: string
    text?: string
    state?: TodoState
    ownerSessionId?: string | null
  }):
    | { ok: true; todo: WorkstreamTodo; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (ws.status === 'archived') {
        return {
          ok: false as const,
          code: 'not_active',
          reason: 'Reopen the workstream before updating tasks.'
        }
      }
      const todo = ws.todos.find((t) => t.id === input.todoId)
      if (!todo) {
        return { ok: false as const, code: 'todo_not_found', reason: 'Todo not found.' }
      }
      const prevRev = ws.revision
      if (input.text !== undefined) {
        todo.text = input.text.trim()
      }
      if (input.state !== undefined) {
        todo.state = input.state
      }
      if (input.ownerSessionId !== undefined) {
        todo.ownerSessionId = input.ownerSessionId
      }
      todo.updatedAt = now
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, todo, workstream: ws }
    })
  }

  reorderTodos(input: {
    projectKey: string
    workstreamId: string
    expectedRevision: number
    orderedTodoIds: string[]
  }): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (ws.revision !== input.expectedRevision) {
        return {
          ok: false as const,
          code: 'stale_revision',
          reason: 'Concurrent todo update detected.'
        }
      }
      const byId = new Map(ws.todos.map((t) => [t.id, t]))
      const reordered: WorkstreamTodo[] = []
      const seen = new Set<string>()
      for (const id of input.orderedTodoIds) {
        const todo = byId.get(id)
        if (todo && !seen.has(id)) {
          reordered.push(todo)
          seen.add(id)
        }
      }
      for (const todo of ws.todos) {
        if (!seen.has(todo.id)) {
          reordered.push(todo)
        }
      }
      ws.todos = reordered.map((t, index) => ({ ...t, position: index, updatedAt: now }))
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, input.expectedRevision)
      return { ok: true as const, workstream: ws }
    })
  }

  recordActivity(input: {
    projectKey: string
    workstreamId: string
    kind: 'milestone' | 'log' | 'report' | 'directive'
    actor: string
    summary: string
    payload?: Record<string, unknown> | null
  }):
    | { ok: true; activityId: string; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      const prevRev = ws.revision
      const activityId = `act_${randomUUID().replace(/-/g, '').slice(0, 10)}`
      ws.activity.push({
        id: activityId,
        kind: input.kind,
        actor: input.actor,
        summary: input.summary,
        payload: input.payload ?? null,
        createdAt: now
      })
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, activityId, workstream: ws }
    })
  }

  setSummary(input: {
    projectKey: string
    workstreamId: string
    stand: string
    next: string
    risks?: string | null
    reason: string
    actor: string
  }): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (ws.status === 'archived') {
        return {
          ok: false as const,
          code: 'not_active',
          reason: 'Reopen the workstream before updating its summary.'
        }
      }
      const prevRev = ws.revision
      const nextVersion = (ws.summary?.version ?? 0) + 1
      ws.summary = {
        version: nextVersion,
        stand: input.stand,
        next: input.next,
        risks: input.risks ?? null,
        reason: input.reason,
        updatedBy: input.actor,
        updatedAt: now,
        seenVersion: ws.summary?.seenVersion ?? 0
      }
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, workstream: ws }
    })
  }

  markSummarySeen(input: {
    projectKey: string
    workstreamId: string
    version?: number
  }): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws || !ws.summary) {
        return { ok: false as const, code: 'not_found', reason: 'No summary available.' }
      }
      const prevRev = ws.revision
      ws.summary.seenVersion = Math.max(
        ws.summary.seenVersion,
        Math.min(input.version ?? ws.summary.version, ws.summary.version)
      )
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, workstream: ws }
    })
  }

  async setLiaisonEnabled(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    enabled: boolean
  }): Promise<
    { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string }
  > {
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
    }
    const notOpen = { ok: false as const, code: 'not_active', reason: 'Workstream is not open.' }
    /** Saves `edit` on the latest record; false when a close owns it or it was since reopened. */
    const save = (edit: (latest: WorkstreamRecord) => boolean): WorkstreamRecord | false =>
      this.db.transaction(() => {
        const latest = this.db.getWorkstream(input.projectKey, input.workstreamId)
        if (
          !latest ||
          latest.status === 'closing' ||
          latest.status === 'archived' ||
          latest.lifecycleEpoch !== ws.lifecycleEpoch
        ) {
          return false
        }
        const prevRev = latest.revision
        if (edit(latest)) {
          latest.revision += 1
          latest.updatedAt = this.nowMs()
          if (!this.db.updateWorkstreamCas(latest, prevRev)) {
            throw new Error('Workstream changed while saving the liaison.')
          }
        }
        return latest
      })

    // saved before the agent starts or stops, so a later toggle is never overwritten
    const chosen = save((latest) => {
      latest.liaisonEnabled = input.enabled
      return true
    })
    if (!chosen) {
      return notOpen
    }
    if (input.enabled && !chosen.liaisonSessionId && this.ports.sessions && ws.homeWorkspaceId) {
      const launched = await this.ports.sessions.launch({
        operationId: `${input.operationId}:liaison`,
        projectKey: ws.projectKey,
        workspaceId: ws.homeWorkspaceId,
        hostId: ws.ownerHostId,
        agent: ws.liaisonAgent,
        model: ws.liaisonModel,
        title: `${ws.name} · Liaison`,
        systemPrompt: buildLiaisonPreamble(ws)
      })
      if (launched.status !== 'started') {
        return { ok: true, workstream: this.db.getWorkstream(ws.projectKey, ws.id) ?? chosen }
      }
      let recorded = false
      const saved = save((latest) => {
        if (!latest.liaisonEnabled || latest.liaisonSessionId) {
          return false
        }
        recorded = true
        latest.liaisonSessionId = launched.sessionId
        latest.sessions.push({
          sessionId: launched.sessionId,
          role: 'liaison',
          memberKey: latest.members[0]?.memberKey ?? null,
          hostId: latest.ownerHostId,
          agent: launched.agent,
          model: launched.model,
          startedAt: launched.startedAt,
          stoppedAt: null
        })
        return true
      })
      if (!recorded) {
        await this.ports.sessions.stop({
          operationId: `${input.operationId}:liaison-discard`,
          projectKey: ws.projectKey,
          sessionId: launched.sessionId
        })
      }
      return saved ? { ok: true, workstream: saved } : notOpen
    }
    const sessionId = chosen.liaisonSessionId
    if (!input.enabled && sessionId && this.ports.sessions) {
      await this.ports.sessions.stop({
        operationId: `${input.operationId}:liaison-stop`,
        projectKey: ws.projectKey,
        sessionId
      })
      const saved = save((latest) => {
        if (latest.liaisonSessionId !== sessionId) {
          return false
        }
        latest.liaisonSessionId = null
        return true
      })
      // the choice is saved, and a close that took over clears the session itself
      return {
        ok: true,
        workstream: saved || (this.db.getWorkstream(ws.projectKey, ws.id) ?? chosen)
      }
    }
    return { ok: true, workstream: chosen }
  }

  /** Restarts a crashed orchestrator up to MAX_ORCHESTRATOR_RESTARTS; bounds restart loops explicitly. */
  async restartOrchestrator(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    expectedRevision?: number
  }): Promise<
    | { ok: true; sessionId: string; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string }
  > {
    return restartWorkstreamOrchestrator(this.db, this.ports, this.nowMs, input)
  }

  async readDoc(input: {
    projectKey: string
    workstreamId: string
    relativePath: string
  }): Promise<{ found: true; content: string; sha256: string } | { found: false }> {
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws?.homeWorkspaceId || !this.ports.workspaces) {
      return { found: false }
    }
    return this.ports.workspaces.readFile({
      projectKey: ws.projectKey,
      workspaceId: ws.homeWorkspaceId,
      relativePath: input.relativePath
    })
  }

  async writeDoc(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    relativePath: string
    content: string
    expectedSha256?: string | null
  }): Promise<
    { status: 'written'; sha256: string } | { status: 'conflict'; currentSha256: string | null }
  > {
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws?.homeWorkspaceId || !this.ports.workspaces) {
      throw new Error('home_unavailable')
    }
    const res = await this.ports.workspaces.writeFile({
      operationId: input.operationId,
      projectKey: ws.projectKey,
      workspaceId: ws.homeWorkspaceId,
      relativePath: input.relativePath,
      content: input.content,
      expectedSha256: input.expectedSha256
    })
    if (res.status === 'written') {
      // Refresh search index with updated doc text.
      this.db.updateWorkstreamCas(ws, ws.revision, input.content)
    }
    return res
  }

  async attachFile(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    fromMemberKey: string
    fromRelativePath: string
    toRelativePath: string
    actor: string
  }): Promise<
    { ok: true; bytes: number; sha256: string } | { ok: false; code: string; reason: string }
  > {
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws?.homeWorkspaceId || !this.ports.workspaces) {
      return {
        ok: false,
        code: 'home_unavailable',
        reason: 'Workstream home workspace unavailable.'
      }
    }
    const member = ws.members.find((m) => m.memberKey === input.fromMemberKey)
    if (!member) {
      return {
        ok: false,
        code: 'member_not_found',
        reason: 'Member workspace not found in workstream.'
      }
    }
    const copied = await this.ports.workspaces.copyFile({
      operationId: input.operationId,
      projectKey: ws.projectKey,
      fromWorkspaceId: member.workspaceId,
      fromRelativePath: input.fromRelativePath,
      toWorkspaceId: ws.homeWorkspaceId,
      toRelativePath: input.toRelativePath
    })
    if (copied.status !== 'copied') {
      return { ok: false, code: copied.code, reason: copied.reason }
    }
    const prevRev = ws.revision
    const now = this.nowMs()
    ws.activity.push({
      id: `act_${randomUUID().slice(0, 8)}`,
      kind: 'attachment',
      actor: input.actor,
      summary: `Attached ${input.fromRelativePath} -> ${input.toRelativePath}`,
      payload: { bytes: copied.bytes, sha256: copied.sha256 },
      createdAt: now
    })
    ws.revision += 1
    ws.updatedAt = now
    this.db.updateWorkstreamCas(ws, prevRev)
    return { ok: true, bytes: copied.bytes, sha256: copied.sha256 }
  }
}
