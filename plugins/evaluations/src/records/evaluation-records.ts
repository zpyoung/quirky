import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { z } from 'zod'
import type { EvaluationsDb } from '../store/evaluations-db'

export type StateKey = { projectKey: string; kind: string; stateId: string }

export type StoredState = {
  documentDigest: string | null
  revision: number
  isOpen: boolean
  state: unknown
  createdAt: number
  updatedAt: number
}

const sendStatusSchema = z.enum(['unknown', 'running', 'stopping', 'closed'])

/** `unknown` covers "about to send" and "sent, no answer": after a crash nobody can tell them apart. */
type SendStatus = z.infer<typeof sendStatusSchema>

/** The request is stored as it will be sent, and never changes. */
export type NewSend = {
  key: StateKey
  operationId: string
  kind: string
  subjectId: string
  request: unknown
  at: number
  dueAt: number
}

export type Send = {
  key: StateKey
  operationId: string
  kind: string
  subjectId: string
  status: SendStatus
  request: unknown
  /** What the receiver calls the work, such as a run ID. Null until it's known. */
  reference: string | null
  reply: unknown
  createdAt: number
  dueAt: number
  failures: number
}

/** A field that is left out keeps its stored value. */
export type SendChange = {
  status: SendStatus
  reference?: string
  reply?: unknown
  dueAt?: number
  failures?: number
}

const parsedJson = z.string().transform((text): unknown => JSON.parse(text))
const documentRow = z.object({ document_json: parsedJson })
const stateKeyRow = z.object({ state_id: z.string() })

const stateRow = z
  .object({
    document_digest: z.string().nullable(),
    revision: z.number(),
    is_open: z.number(),
    state_json: parsedJson,
    created_at: z.number(),
    updated_at: z.number()
  })
  .transform((row): StoredState => ({
    documentDigest: row.document_digest,
    revision: row.revision,
    isOpen: row.is_open === 1,
    state: row.state_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }))

const sendRow = z
  .object({
    project_key: z.string(),
    operation_id: z.string(),
    kind: z.string(),
    state_kind: z.string(),
    state_id: z.string(),
    subject_id: z.string(),
    status: sendStatusSchema,
    request_json: parsedJson,
    reference: z.string().nullable(),
    reply_json: parsedJson.nullable(),
    created_at: z.number(),
    due_at: z.number(),
    failures: z.number()
  })
  .transform((row): Send => ({
    key: { projectKey: row.project_key, kind: row.state_kind, stateId: row.state_id },
    operationId: row.operation_id,
    kind: row.kind,
    subjectId: row.subject_id,
    status: row.status,
    request: row.request_json,
    reference: row.reference,
    reply: row.reply_json,
    createdAt: row.created_at,
    dueAt: row.due_at,
    failures: row.failures
  }))

/** Accepts what `canonicalJson` accepts, whose sorted text took a third of each large save. */
function isExactJson(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return ['string', 'boolean'].includes(typeof value) || value === null || Number.isFinite(value)
  }
  if (Array.isArray(value)) {
    return Array.from(value).every(isExactJson)
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every(isExactJson)
  )
}

/** Throws on a value that JSON would drop or turn into null, such as an infinite limit. */
function exactJson(value: unknown): string {
  if (!isExactJson(value)) {
    throw new TypeError('canonical_json_unsupported_value')
  }
  return JSON.stringify(value)
}

/** Write inside `transaction`: it also checks that this worker is still the current one. */
export class EvaluationRecords {
  constructor(private readonly store: Pick<EvaluationsDb, 'db' | 'transaction'>) {}

  transaction<T>(work: () => T): T {
    return this.store.transaction(work)
  }

  /** An equal repeat is fine. Other content under the same digest throws `document_conflict`. */
  putDocument(
    projectKey: string,
    kind: string,
    digest: string,
    document: unknown,
    at: number
  ): void {
    const { changes } = this.store.db
      .prepare(
        `INSERT INTO evaluation_documents(project_key, kind, digest, document_json, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
      )
      .run(projectKey, kind, digest, exactJson(document), at)
    if (
      changes === 0 &&
      canonicalJson(this.document(projectKey, kind, digest)) !== canonicalJson(document)
    ) {
      throw new Error('document_conflict')
    }
  }

  /** Null when missing. */
  document(projectKey: string, kind: string, digest: string): unknown {
    const row = this.store.db
      .prepare(
        `SELECT document_json FROM evaluation_documents
         WHERE project_key = ? AND kind = ? AND digest = ?`
      )
      .get(projectKey, kind, digest)
    return row === undefined ? null : documentRow.parse(row).document_json
  }

  /** False when it exists already; the stored state is then left as it is. */
  openState(
    key: StateKey,
    input: { documentDigest: string | null; state: unknown; at: number }
  ): boolean {
    const { changes } = this.store.db
      .prepare(
        `INSERT INTO evaluation_states(
           project_key, kind, state_id, document_digest, revision, is_open, state_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?) ON CONFLICT DO NOTHING`
      )
      .run(
        key.projectKey,
        key.kind,
        key.stateId,
        input.documentDigest,
        exactJson(input.state),
        input.at,
        input.at
      )
    return changes === 1
  }

  state(key: StateKey): StoredState | null {
    const row = this.store.db
      .prepare(
        `SELECT document_digest, revision, is_open, state_json, created_at, updated_at
         FROM evaluation_states WHERE project_key = ? AND kind = ? AND state_id = ?`
      )
      .get(key.projectKey, key.kind, key.stateId)
    return row === undefined ? null : stateRow.parse(row)
  }

  /** Adds one to the revision. Throws `state_changed` when `expectedRevision` isn't the stored one. */
  saveState(
    key: StateKey,
    expectedRevision: number,
    next: { state: unknown; isOpen: boolean; at: number }
  ): void {
    const { changes } = this.store.db
      .prepare(
        `UPDATE evaluation_states
         SET state_json = ?, is_open = ?, updated_at = ?, revision = revision + 1
         WHERE project_key = ? AND kind = ? AND state_id = ? AND revision = ?`
      )
      .run(
        exactJson(next.state),
        next.isOpen ? 1 : 0,
        next.at,
        key.projectKey,
        key.kind,
        key.stateId,
        expectedRevision
      )
    if (changes === 0) {
      throw new Error('state_changed')
    }
  }

  openStates(projectKey: string, kind: string): StateKey[] {
    return this.store.db
      .prepare(
        `SELECT state_id FROM evaluation_states
         WHERE project_key = ? AND kind = ? AND is_open = 1 ORDER BY updated_at, state_id`
      )
      .all(projectKey, kind)
      .map((row) => ({ projectKey, kind, stateId: stateKeyRow.parse(row).state_id }))
  }

  /** Commit it before sending. Throws on a repeated operation ID. */
  addSend(send: NewSend): void {
    this.store.db
      .prepare(
        `INSERT INTO evaluation_sends(
           project_key, operation_id, kind, state_kind, state_id, subject_id, status,
           request_json, created_at, due_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?)`
      )
      .run(
        send.key.projectKey,
        send.operationId,
        send.kind,
        send.key.kind,
        send.key.stateId,
        send.subjectId,
        exactJson(send.request),
        send.at,
        send.dueAt
      )
  }

  /** In the order they were added. */
  sends(key: StateKey): Send[] {
    return this.store.db
      .prepare(
        `SELECT * FROM evaluation_sends
         WHERE project_key = ? AND state_kind = ? AND state_id = ? ORDER BY rowid`
      )
      .all(key.projectKey, key.kind, key.stateId)
      .map((row) => sendRow.parse(row))
  }

  /** False when the row is no longer in `from`, so somebody else handled the answer. */
  moveSend(projectKey: string, operationId: string, from: SendStatus, next: SendChange): boolean {
    const { changes } = this.store.db
      .prepare(
        `UPDATE evaluation_sends
         SET status = ?, reference = COALESCE(?, reference), reply_json = COALESCE(?, reply_json),
             due_at = COALESCE(?, due_at), failures = COALESCE(?, failures)
         WHERE project_key = ? AND operation_id = ? AND status = ?`
      )
      .run(
        next.status,
        next.reference ?? null,
        next.reply === undefined ? null : exactJson(next.reply),
        next.dueAt ?? null,
        next.failures ?? null,
        projectKey,
        operationId,
        from
      )
    return changes === 1
  }

  /**
   * Call inside a transaction. Throws `work_outstanding` while a send isn't closed.
   * Only a person who has seen what may still be running can force it.
   */
  deleteProject(projectKey: string, isForced: boolean): void {
    const outstanding = this.store.db
      .prepare(
        "SELECT 1 FROM evaluation_sends WHERE project_key = ? AND status <> 'closed' LIMIT 1"
      )
      .get(projectKey)
    if (outstanding !== undefined && !isForced) {
      throw new Error('work_outstanding')
    }
    for (const table of ['evaluation_documents', 'evaluation_states', 'evaluation_sends']) {
      this.store.db.prepare(`DELETE FROM ${table} WHERE project_key = ?`).run(projectKey)
    }
  }
}
