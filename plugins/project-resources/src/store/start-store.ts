import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import {
  digestOfStart,
  startPayloadSchema,
  startReasonSchema,
  startTargetSchema,
  type StartPayload,
  type StartReason
} from '../start-draft'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import type { StoreScope } from './resources-db'

const KEPT_AFTER_END_MS = 30 * 24 * 60 * 60 * 1000

const statusSchema = z.enum([
  'draft',
  'sending',
  'unknown',
  'opened',
  'applied',
  'refused',
  'canceled'
])
export type StartStatus = z.infer<typeof statusSchema>
/** Asked for, and nobody has said yet what became of it. */
export const UNRESOLVED: readonly StartStatus[] = ['sending', 'unknown', 'opened']

const rowSchema = z.object({
  id: z.string(),
  target: startTargetSchema,
  /** The first line of the goal. Desktop callers only. */
  summary: z.string(),
  placeName: z.string(),
  subject: z.string(),
  /** Null once it is settled or has expired. */
  payload: z.string().nullable(),
  digest: z.string(),
  expiresAt: z.number(),
  status: statusSchema,
  sentAt: z.number().nullable(),
  /** The session, loop or Workstream it became. */
  reference: z.string().nullable(),
  worker: z.enum(['pending', 'started', 'not_started', 'stopped', 'unknown']).nullable(),
  prompt: z.enum(['sent', 'missed', 'unconfirmed']).nullable(),
  reason: startReasonSchema.nullable(),
  /** The run and step of a preset that it was planned for. Both or neither. */
  presetRunId: z.string().nullable(),
  presetStepId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type StartRow = z.infer<typeof rowSchema>
type Change = Partial<
  Pick<StartRow, 'payload' | 'sentAt' | 'reference' | 'worker' | 'prompt' | 'reason'>
> & { status: StartStatus }

const COLUMNS = `id, target, summary, place_name AS placeName, subject, payload, digest,
  expires_at AS expiresAt, status, sent_at AS sentAt, reference, worker, prompt, reason,
  preset_run_id AS presetRunId, preset_step_id AS presetStepId, created_at AS createdAt,
  updated_at AS updatedAt`

/** What someone reviewed, and what became of it. */
export class StartStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  private get at(): [string, string] {
    return [OWNING_HOST, this.scope.projectKey]
  }

  private one(where: string, ...values: string[]): StartRow | null {
    const row = this.scope.db
      .prepare(`SELECT ${COLUMNS} FROM starts WHERE host_id = ? AND project_key = ? AND ${where}`)
      .get(...this.at, ...values)
    return row ? rowSchema.parse({ ...row }) : null
  }

  /** Only what the user planned here, so an ID alone never reaches someone else's draft. */
  require(id: string, subject: string): StartRow {
    const row = this.one('id = ?', id)
    if (row?.subject !== subject) {
      throw new ReferenceRefusal('not_found')
    }
    return row
  }

  /** For what this plugin itself keeps about the start. Never for what a caller names. */
  find(id: string): StartRow | null {
    return this.one('id = ?', id)
  }

  byDigest(digest: string): StartRow | null {
    return this.one('digest = ?', digest)
  }

  /** The newest one for a step of a preset run that ended before anything was started. */
  lastEnded(runId: string, stepId: string): StartRow | null {
    return this.one(
      `preset_run_id = ? AND preset_step_id = ? AND status IN ('canceled', 'refused')
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      runId,
      stepId
    )
  }

  /** Newest first. A change of state never moves one between pages. */
  list({ limit, cursor }: { limit: number; cursor?: string }): {
    items: StartRow[]
    nextCursor: string | null
  } {
    const [, createdAt, before] = cursor ? readPageCursor(cursor) : [0, null, '']
    const rows = this.scope.db
      .prepare(
        `SELECT ${COLUMNS} FROM starts
         WHERE host_id = ? AND project_key = ? AND (? IS NULL OR (created_at, id) < (?, ?))
         ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .all(...this.at, createdAt, createdAt, before, limit + 1)
      .map((row) => rowSchema.parse({ ...row }))
    const items = rows.slice(0, limit)
    const last = rows.length > limit ? items.at(-1) : undefined
    return { items, nextCursor: last ? writePageCursor([0, last.createdAt, last.id]) : null }
  }

  /** Forgets what ended long ago and what can't be started any more. */
  tidy(subject: string): void {
    const { db, now } = this.scope
    const time = now()
    db.prepare(
      `DELETE FROM starts WHERE host_id = ? AND project_key = ? AND (
         (status = 'draft' AND subject = ?)
         OR (status IN ('canceled', 'refused') AND updated_at < ?))`
    ).run(...this.at, subject, time - KEPT_AFTER_END_MS)
    db.prepare(
      `UPDATE starts SET status = 'canceled', reason = 'expired', payload = NULL, updated_at = ?
       WHERE host_id = ? AND project_key = ? AND status = 'draft' AND expires_at <= ?`
    ).run(time, ...this.at, time)
    db.prepare(
      `UPDATE starts SET payload = NULL
       WHERE host_id = ? AND project_key = ? AND payload IS NOT NULL AND expires_at <= ?`
    ).run(...this.at, time)
  }

  draft(
    start: Pick<
      StartRow,
      | 'id'
      | 'summary'
      | 'placeName'
      | 'subject'
      | 'digest'
      | 'expiresAt'
      | 'presetRunId'
      | 'presetStepId'
    >,
    payload: { text: string; value: StartPayload }
  ): void {
    const { db, now } = this.scope
    const time = now()
    db.prepare(
      `INSERT INTO starts (host_id, project_key, id, target, summary, place_name, subject, payload,
         digest, expires_at, status, preset_run_id, preset_step_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`
    ).run(
      ...this.at,
      start.id,
      payload.value.target,
      start.summary,
      start.placeName,
      start.subject,
      payload.text,
      start.digest,
      start.expiresAt,
      start.presetRunId,
      start.presetStepId,
      time,
      time
    )
    const insert = db.prepare(
      `INSERT INTO start_resources
         (host_id, project_key, start_id, resource_id, revision, binding_revision)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    for (const { id, revision, bindingRevision } of payload.value.resources) {
      insert.run(...this.at, start.id, id, revision, bindingRevision)
    }
  }

  /** False when it is no longer as the caller read it, and then nothing changed. */
  change(row: StartRow, change: Change): boolean {
    const { status, payload, sentAt, reference, worker, prompt, reason } = { ...row, ...change }
    const { changes } = this.scope.db
      .prepare(
        `UPDATE starts SET status = ?, payload = ?, sent_at = ?, reference = ?, worker = ?,
           prompt = ?, reason = ?, updated_at = ?
         WHERE host_id = ? AND project_key = ? AND id = ? AND status = ? AND sent_at IS ?`
      )
      .run(
        status,
        payload,
        sentAt,
        reference,
        worker,
        prompt,
        reason,
        this.scope.now(),
        ...this.at,
        row.id,
        row.status,
        row.sentAt
      )
    return Number(changes) === 1
  }

  /** Nothing was started, and nothing will be. */
  end(row: StartRow, status: 'canceled' | 'refused', reason: StartReason): boolean {
    return this.change(row, { status, reason, payload: null })
  }

  /** Those that are still saved. */
  resourcesOf(id: string): string[] {
    return this.scope.db
      .prepare(
        `SELECT resource_id AS id FROM start_resources
         WHERE host_id = ? AND project_key = ? AND start_id = ? ORDER BY resource_id`
      )
      .all(...this.at, id)
      .map((row) => z.string().parse(row.id))
  }

  /** The start itself becomes the place where the resource is used. */
  listUnder(id: string, resourceId: string): void {
    this.scope.db
      .prepare(
        `UPDATE start_resources SET listed = 1
         WHERE host_id = ? AND project_key = ? AND start_id = ? AND resource_id = ?`
      )
      .run(...this.at, id, resourceId)
  }
}

export const isExpired = ({ expiresAt }: Pick<StartRow, 'expiresAt'>, now = Date.now()) =>
  expiresAt <= now

/** Null once it was cleared, or when a newer version of the plugin wrote it. */
export function payloadOf({ payload }: Pick<StartRow, 'payload'>): StartPayload | null {
  const read = payload === null ? null : startPayloadSchema.safeParse(JSON.parse(payload))
  return read?.success ? read.data : null
}

/** What was reviewed, or null when the row no longer says exactly that. */
export function reviewedIn(row: StartRow, projectKey: string): StartPayload | null {
  return row.payload !== null &&
    digestOfStart({ ...row, projectKey, payload: row.payload }) === row.digest
    ? payloadOf(row)
    : null
}
