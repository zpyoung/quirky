import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ScopeEvent } from '../contracts/scope-v1'
import type {
  ClosePreviewRecord,
  ScopeLeaseRecord,
  WorkstreamRecord
} from '../domain/workstream-types'
import { WORKSTREAMS_SCHEMA_VERSION } from '../domain/workstream-types'
import {
  WORKSTREAMS_SCHEMA_SQL,
  type OperationReceipt,
  type ScopeEventDraft,
  type WorkflowOriginRecord
} from './workstreams-schema'
import { clipScopeEventText } from './scope-event-text-limit'

export type { OperationReceipt, ScopeEventDraft, WorkflowOriginRecord }

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Private SQLite store for quirky.workstreams with atomic CAS, workspace claims, leases, receipts, and search. */
export class WorkstreamsDb {
  readonly db: DatabaseSync

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new DatabaseSync(dbPath)
    // the plugin worker can hold the same file; set before the first statement that takes a lock
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec(WORKSTREAMS_SCHEMA_SQL)
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING')
      .run('schema_version', String(WORKSTREAMS_SCHEMA_VERSION))
  }

  close(): void {
    this.db.close()
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private buildSearchText(ws: WorkstreamRecord, extraDocText = ''): string {
    const parts = [
      ws.id,
      ws.slug,
      ws.name,
      ws.goal,
      ws.tracker?.id ?? '',
      ws.tracker?.namespace ?? '',
      ...ws.members.map((m) => `${m.label} ${m.branch ?? ''}`),
      ...ws.todos.map((t) => t.text),
      ...ws.activity.map((a) => a.summary),
      ...ws.decisions.map((d) => `${d.question} ${d.answerText ?? ''}`),
      ws.summary?.stand ?? '',
      ws.summary?.next ?? '',
      ws.summary?.risks ?? '',
      extraDocText
    ]
    return parts.join('\n').toLowerCase()
  }

  getWorkstream(projectKey: string, id: string): WorkstreamRecord | null {
    const row = this.db
      .prepare('SELECT data_json FROM workstreams WHERE project_key = ? AND id = ?')
      .get(projectKey, id) as { data_json: string } | undefined
    return row ? (JSON.parse(row.data_json) as WorkstreamRecord) : null
  }

  listWorkstreams(
    projectKey: string,
    options: { includeArchived?: boolean; includeRestricted?: boolean; query?: string } = {}
  ): WorkstreamRecord[] {
    const rows = this.db
      .prepare(
        'SELECT data_json, search_text FROM workstreams WHERE project_key = ? ORDER BY updated_at DESC'
      )
      .all(projectKey) as { data_json: string; search_text: string }[]
    const q = options.query?.trim().toLowerCase() ?? ''
    const results: WorkstreamRecord[] = []
    for (const row of rows) {
      const ws = JSON.parse(row.data_json) as WorkstreamRecord
      if (!options.includeRestricted && ws.restricted) {
        continue
      }
      if (!options.includeArchived && ws.status === 'archived') {
        continue
      }
      if (q && !row.search_text.includes(q)) {
        continue
      }
      results.push(ws)
    }
    return results
  }

  /** Whether any unarchived Workstream, in any project, counts this session as a running worker. */
  hasLiveWorker(sessionId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM workstreams, json_each(workstreams.data_json, '$.sessions') AS session
           WHERE workstreams.status <> 'archived'
             AND json_extract(session.value, '$.sessionId') = ?
             AND json_extract(session.value, '$.role') = 'worker'
             AND json_extract(session.value, '$.stoppedAt') IS NULL LIMIT 1`
        )
        .get(sessionId)
    )
  }

  insertWorkstream(ws: WorkstreamRecord, docText = ''): void {
    this.db
      .prepare(
        `INSERT INTO workstreams(id, project_key, slug, status, restricted, lifecycle_epoch, revision, membership_revision, doc_text, search_text, data_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ws.id,
        ws.projectKey,
        ws.slug,
        ws.status,
        ws.restricted ? 1 : 0,
        ws.lifecycleEpoch,
        ws.revision,
        ws.membershipRevision,
        docText,
        this.buildSearchText(ws, docText),
        JSON.stringify(ws),
        ws.updatedAt
      )
  }

  updateWorkstreamCas(
    ws: WorkstreamRecord,
    expectedRevision: number,
    extraDocText?: string
  ): boolean {
    const existing = this.db
      .prepare('SELECT doc_text FROM workstreams WHERE id = ? AND project_key = ?')
      .get(ws.id, ws.projectKey) as { doc_text: string } | undefined
    const nextDocText =
      extraDocText !== undefined
        ? [existing?.doc_text ?? '', extraDocText].filter(Boolean).join('\n')
        : (existing?.doc_text ?? '')
    // A note about a linked resource keeps the revision, so this save may not have read it yet.
    const read = new Set(ws.activity.map((item) => item.id))
    const noted = this.getWorkstream(ws.projectKey, ws.id)?.activity.filter(
      (item) => !read.has(item.id)
    )
    const saved = noted?.length ? { ...ws, activity: [...ws.activity, ...noted] } : ws
    const res = this.db
      .prepare(
        `UPDATE workstreams
         SET status = ?, lifecycle_epoch = ?, revision = ?, membership_revision = ?, doc_text = ?, search_text = ?, data_json = ?, updated_at = ?
         WHERE id = ? AND project_key = ? AND revision = ?`
      )
      .run(
        ws.status,
        ws.lifecycleEpoch,
        ws.revision,
        ws.membershipRevision,
        nextDocText,
        this.buildSearchText(saved, nextDocText),
        JSON.stringify(saved),
        ws.updatedAt,
        ws.id,
        ws.projectKey,
        expectedRevision
      )
    return Number(res.changes) === 1
  }

  claimWorkspace(
    workspaceId: string,
    workstreamId: string,
    projectKey: string,
    now: number
  ): boolean {
    const existing = this.db
      .prepare('SELECT workstream_id FROM active_workspace_claims WHERE workspace_id = ?')
      .get(workspaceId) as { workstream_id: string } | undefined
    if (existing?.workstream_id === workstreamId) {
      return true
    }
    const result = this.db
      .prepare(
        `INSERT INTO active_workspace_claims(workspace_id, workstream_id, project_key, claimed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET workstream_id=excluded.workstream_id, project_key=excluded.project_key, claimed_at=excluded.claimed_at
         WHERE EXISTS (SELECT 1 FROM workstreams WHERE id=active_workspace_claims.workstream_id AND status='archived')`
      )
      .run(workspaceId, workstreamId, projectKey, now)
    return Number(result.changes) === 1
  }

  releaseWorkspaceClaim(workspaceId: string, workstreamId: string): void {
    this.db
      .prepare('DELETE FROM active_workspace_claims WHERE workspace_id = ? AND workstream_id = ?')
      .run(workspaceId, workstreamId)
  }

  releaseAllClaimsForWorkstream(workstreamId: string): void {
    this.db.prepare('DELETE FROM active_workspace_claims WHERE workstream_id = ?').run(workstreamId)
  }

  findWorkspaceHolder(workspaceId: string): string | null {
    const row = this.db
      .prepare('SELECT workstream_id FROM active_workspace_claims WHERE workspace_id = ?')
      .get(workspaceId) as { workstream_id: string } | undefined
    return row?.workstream_id ?? null
  }

  /** Returns the non-archived workstream that prevents a claim from being taken over. */
  findActiveWorkspaceHolder(workspaceId: string): WorkstreamRecord | null {
    const row = this.db
      .prepare(
        `SELECT w.data_json FROM active_workspace_claims c JOIN workstreams w ON w.id=c.workstream_id
       WHERE c.workspace_id=? AND w.status<>'archived'`
      )
      .get(workspaceId)
    return row ? JSON.parse(String(row.data_json)) : null
  }

  getReceipt(projectKey: string, operationId: string): OperationReceipt | null {
    const row = this.db
      .prepare(
        'SELECT kind, result_json, created_at FROM operation_receipts WHERE project_key = ? AND operation_id = ?'
      )
      .get(projectKey, operationId) as
      | { kind: string; result_json: string; created_at: number }
      | undefined
    if (!row) {
      return null
    }
    return {
      projectKey,
      operationId,
      kind: row.kind,
      result: JSON.parse(row.result_json),
      createdAt: row.created_at
    }
  }

  saveReceipt(
    projectKey: string,
    operationId: string,
    kind: string,
    result: unknown,
    now: number
  ): void {
    this.db
      .prepare(
        `INSERT INTO operation_receipts(project_key, operation_id, kind, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_key, operation_id) DO NOTHING`
      )
      .run(projectKey, operationId, kind, JSON.stringify(result), now)
  }

  deleteReceipt(projectKey: string, operationId: string): void {
    this.db
      .prepare('DELETE FROM operation_receipts WHERE project_key = ? AND operation_id = ?')
      .run(projectKey, operationId)
  }

  /** The sessions `scope.startWorker` started since then, so not the ones a person registered. */
  listScopeWorkerSessions(projectKey: string, since: number): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT json_extract(result_json, '$.sessionId') AS session_id FROM operation_receipts
         WHERE project_key = ? AND operation_id >= 'scope.startWorker:' AND operation_id < 'scope.startWorker;' AND created_at >= ?`
      )
      .all(projectKey, since)
    return new Set(rows.map((row) => String(row.session_id)))
  }

  /** Oldest first. */
  listReceipts(projectKey: string, kind: string): { result: unknown }[] {
    return this.db
      .prepare(
        'SELECT result_json FROM operation_receipts WHERE project_key = ? AND kind = ? ORDER BY created_at, rowid'
      )
      .all(projectKey, kind)
      .map((row) => ({ result: JSON.parse(String(row.result_json)) }))
  }

  getLease(leaseId: string): ScopeLeaseRecord | null {
    const row = this.db
      .prepare('SELECT data_json FROM scope_leases WHERE lease_id = ?')
      .get(leaseId) as { data_json: string } | undefined
    return row ? (JSON.parse(row.data_json) as ScopeLeaseRecord) : null
  }

  getActiveLeaseForScope(scopeId: string, now: number): ScopeLeaseRecord | null {
    const rows = this.db
      .prepare('SELECT data_json FROM scope_leases WHERE scope_id = ? AND released_at IS NULL')
      .all(scopeId) as { data_json: string }[]
    for (const row of rows) {
      const lease = JSON.parse(row.data_json) as ScopeLeaseRecord
      if (lease.expiresAt > now) {
        return lease
      }
    }
    return null
  }

  /** The newest lease nobody released. It may have expired, since its holder can still renew it. */
  getHeldLease(scopeId: string): ScopeLeaseRecord | null {
    const row = this.db
      .prepare(
        'SELECT data_json FROM scope_leases WHERE scope_id = ? AND released_at IS NULL ORDER BY rowid DESC LIMIT 1'
      )
      .get(scopeId)
    return row ? JSON.parse(String(row.data_json)) : null
  }

  /** Keeps an old lease's cleanup from ending a replacement scope, even after expiry. */
  hasNewerUnreleasedLease(scopeId: string, leaseId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT lease_id FROM scope_leases WHERE scope_id = ? AND rowid > (SELECT rowid FROM scope_leases WHERE lease_id = ?) AND released_at IS NULL LIMIT 1'
        )
        .get(scopeId, leaseId)
    )
  }

  saveLease(lease: ScopeLeaseRecord): void {
    this.db
      .prepare(
        `INSERT INTO scope_leases(lease_id, scope_id, project_key, consumer_plugin_key, operation_id, data_json, released_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(lease_id) DO UPDATE SET data_json = excluded.data_json, released_at = excluded.released_at`
      )
      .run(
        lease.leaseId,
        lease.scopeId,
        lease.projectKey,
        lease.consumerPluginKey,
        lease.operationId,
        JSON.stringify(lease),
        lease.releasedAt
      )
  }

  appendScopeEvent(
    projectKey: string,
    scopeId: string,
    event: ScopeEventDraft,
    now: number
  ): ScopeEvent {
    const info = this.db
      .prepare(
        'INSERT INTO scope_events(event_id, project_key, scope_id, data_json, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(event.eventId, projectKey, scopeId, JSON.stringify(event), now)
    const seq = Number(info.lastInsertRowid)
    const full = { ...event, cursor: String(seq) } as ScopeEvent
    this.db
      .prepare('UPDATE scope_events SET data_json = ? WHERE seq = ?')
      .run(JSON.stringify(full), seq)
    return full
  }

  hasScopeEvent(eventId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM scope_events WHERE event_id = ?').get(eventId))
  }

  /** Drops a reopened decision's answer, so a reader that hasn't seen it never acts on it. */
  retractDecisionSettlements(projectKey: string, scopeId: string, decisionId: string): void {
    this.db
      .prepare(
        `DELETE FROM scope_events WHERE project_key = ? AND scope_id = ?
         AND json_extract(data_json, '$.kind') = 'scope.decision.settled'
         AND json_extract(data_json, '$.decisionId') = ?`
      )
      .run(projectKey, scopeId, decisionId)
  }

  listScopeEvents(
    projectKey: string,
    options: { scopeId?: string; cursor?: string; limit?: number } = {}
  ): { events: ScopeEvent[]; cursor: string | null } {
    const afterSeq = options.cursor ? Number.parseInt(options.cursor, 10) : 0
    let start = Number.isFinite(afterSeq) && afterSeq > 0 ? afterSeq : 0
    // a cursor past every id ever issued is from a feed since reset or restored: read it again.
    if (
      start > 0 &&
      !this.db
        .prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'scope_events' AND seq >= ?")
        .get(start)
    ) {
      start = 0
    }
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100)
    const rows = options.scopeId
      ? (this.db
          .prepare(
            'SELECT seq, data_json FROM scope_events WHERE project_key = ? AND scope_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
          )
          .all(projectKey, options.scopeId, start, limit) as { seq: number; data_json: string }[])
      : (this.db
          .prepare(
            'SELECT seq, data_json FROM scope_events WHERE project_key = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
          )
          .all(projectKey, start, limit) as { seq: number; data_json: string }[])
    const events = rows.map((r) => JSON.parse(r.data_json) as ScopeEvent)
    const last = rows.at(-1)
    return {
      events: events.map(clipScopeEventText),
      cursor: last ? String(last.seq) : (options.cursor ?? null)
    }
  }

  saveClosePreview(preview: ClosePreviewRecord): void {
    this.db
      .prepare(
        `INSERT INTO close_previews(preview_id, workstream_id, project_key, data_json, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(preview_id) DO UPDATE SET data_json = excluded.data_json, expires_at = excluded.expires_at`
      )
      .run(
        preview.previewId,
        preview.workstreamId,
        preview.projectKey,
        JSON.stringify(preview),
        preview.expiresAt
      )
  }

  getClosePreview(projectKey: string, previewId: string): ClosePreviewRecord | null {
    const row = this.db
      .prepare('SELECT data_json FROM close_previews WHERE project_key = ? AND preview_id = ?')
      .get(projectKey, previewId) as { data_json: string } | undefined
    return row ? (JSON.parse(row.data_json) as ClosePreviewRecord) : null
  }

  saveWorkflowOrigin(record: WorkflowOriginRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_origins(project_key, step_key, attempt, state, resource_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(step_key) DO UPDATE SET attempt = excluded.attempt, state = excluded.state, resource_json = excluded.resource_json, updated_at = excluded.updated_at`
      )
      .run(
        record.projectKey,
        record.stepKey,
        record.attempt,
        record.state,
        JSON.stringify(record.resource),
        record.updatedAt
      )
  }

  getWorkflowOrigin(projectKey: string, stepKey: string): WorkflowOriginRecord | null {
    const row = this.db
      .prepare(
        'SELECT attempt, state, resource_json, updated_at FROM workflow_origins WHERE project_key = ? AND step_key = ?'
      )
      .get(projectKey, stepKey) as
      | {
          attempt: number
          state: 'incomplete' | 'live' | 'ended'
          resource_json: string
          updated_at: number
        }
      | undefined
    if (!row) {
      return null
    }
    return {
      projectKey,
      stepKey,
      attempt: row.attempt,
      state: row.state,
      resource: JSON.parse(row.resource_json),
      updatedAt: row.updated_at
    }
  }
}
