import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  charactersOf,
  frozenSourceSchema,
  saltedDigest,
  sha256,
  type CopiedText,
  type FrozenInput,
  type FrozenInputRef,
  type FrozenInputState,
  type FrozenInputUse
} from '../frozen-input'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST, type ResourceEntry } from '../resource-entry'
import type { Receipt } from './operation-receipts'
import { readPageCursor, writePageCursor } from './resource-page-cursor'
import type { StoreScope } from './resources-db'

const DAY_MS = 24 * 60 * 60 * 1000
const KEPT_FOR_MS = 90 * DAY_MS
const RENEWED_BELOW_MS = 60 * DAY_MS
const USE_IS_FRESH_MS = 60 * 60 * 1000
const MAX_KEPT = 200

const rowSchema = z.object({
  id: z.string(),
  resourceId: z.string(),
  hasResource: z.number(),
  bindingRevision: z.number(),
  label: z.string(),
  source: z.string(),
  revision: z.string(),
  digest: z.string(),
  contentDigest: z.string(),
  characters: z.number(),
  state: z.enum(['kept', 'expired', 'deleted']),
  withdrawnAt: z.number().nullable(),
  withdrawals: z.number(),
  capturedAt: z.number(),
  expiresAt: z.number()
})
const COLUMNS = `id, resource_id AS resourceId, binding_revision AS bindingRevision, label,
  source_json AS source, revision, digest, content_digest AS contentDigest, characters, state,
  withdrawn_at AS withdrawnAt, withdrawals, captured_at AS capturedAt, expires_at AS expiresAt,
  EXISTS (SELECT 1 FROM resources r WHERE r.host_id = frozen_inputs.host_id
    AND r.project_key = frozen_inputs.project_key AND r.id = frozen_inputs.resource_id)
    AS hasResource`

const useSchema = z.object({
  inputId: z.string(),
  consumer: z.string(),
  kind: z.enum(['loop', 'pipeline-run']),
  placeId: z.string(),
  name: z.string(),
  firstAt: z.number(),
  lastAt: z.number()
})
export type RecordedUse = z.infer<typeof useSchema>

const countSchema = z.object({ total: z.number() })
const keptText = z.object({ body: z.string(), salt: z.string() })

export type UsableInput =
  | { status: 'ok'; input: FrozenInput; salt: string; text: string }
  | { status: Exclude<FrozenInputState, 'kept'> | 'mismatch' | 'missing' }

/**
 * Exact copies of one project. `withdrawals` is how often the owner took the project back from this
 * plugin: a copy from before the last time is never allowed again.
 */
export class FrozenInputStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  /** The same content of the same source again only keeps the earlier copy for longer. */
  save(
    { id: resourceId, binding }: Pick<ResourceEntry, 'id' | 'binding'>,
    { source, revisionOf, label, text }: CopiedText,
    withdrawals: number
  ): Receipt {
    const { db, projectKey, now } = this.scope
    const at = now()
    const expiresAt = at + KEPT_FOR_MS
    const sourceJson = JSON.stringify(source)
    const contentDigest = sha256(text)
    const existing = db
      .prepare(
        `SELECT id FROM frozen_inputs WHERE ${this.usableNow} AND resource_id = ?
           AND binding_revision = ? AND source_json = ? AND content_digest = ?`
      )
      .get(
        ...this.project,
        at,
        withdrawals,
        resourceId,
        binding.revision,
        sourceJson,
        contentDigest
      )
    if (existing) {
      const subjectId = z.string().parse(existing.id)
      this.keepUntil(subjectId, expiresAt)
      return { subjectId, outcome: 'exists' }
    }
    if (this.keptCount() >= MAX_KEPT) {
      throw new ReferenceRefusal('copy_limit')
    }
    const id = `inp_${randomUUID()}`
    const salt = randomBytes(32).toString('hex')
    const digest = saltedDigest(salt, text)
    db.prepare(
      `INSERT INTO frozen_inputs(host_id, project_key, id, resource_id, binding_revision, label,
         source_json, revision, digest, salt, content_digest, body, characters, state, withdrawals,
         captured_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kept', ?, ?, ?)`
    ).run(
      OWNING_HOST,
      projectKey,
      id,
      resourceId,
      binding.revision,
      label,
      sourceJson,
      `${revisionOf}:${digest}`,
      digest,
      salt,
      contentDigest,
      text,
      charactersOf(text),
      withdrawals,
      at,
      expiresAt
    )
    return { subjectId: id, outcome: 'saved' }
  }

  require(id: string, withdrawals: number): FrozenInput {
    const input = this.find(id, withdrawals)
    if (!input) {
      throw new ReferenceRefusal('not_found')
    }
    return input
  }

  /** Newest first: the copies of one resource, or every copy of the project. */
  list(
    page: { resourceId?: string; onlyUsable?: boolean; limit: number; cursor?: string },
    withdrawals: number
  ): { items: FrozenInput[]; total: number; usable: number; nextCursor: string | null } {
    const { db, now } = this.scope
    const { resourceId } = page
    const ofResource = resourceId === undefined ? '' : 'AND resource_id = ?'
    const resource = resourceId === undefined ? [] : [resourceId]
    const usable = {
      where: `${this.usableNow} ${ofResource}`,
      values: [...this.project, now(), withdrawals, ...resource]
    }
    const all = {
      where: `host_id = ? AND project_key = ? ${ofResource}`,
      values: [...this.project, ...resource]
    }
    const { where, values }: typeof usable = page.onlyUsable ? usable : all
    const [capturedAt, , after] = page.cursor
      ? readPageCursor(page.cursor)
      : [Number.MAX_SAFE_INTEGER, 0, '']
    const rows = db
      .prepare(
        `SELECT ${COLUMNS} FROM frozen_inputs WHERE ${where} AND (captured_at, id) < (?, ?)
         ORDER BY captured_at DESC, id DESC LIMIT ?`
      )
      .all(...values, capturedAt, after, page.limit + 1)
    const items = rows.slice(0, page.limit).map((row) => this.read(row, withdrawals))
    const last = rows.length > page.limit ? items.at(-1) : undefined
    const count = (counted: typeof usable) =>
      countSchema.parse(
        db
          .prepare(`SELECT COUNT(*) AS total FROM frozen_inputs WHERE ${counted.where}`)
          .get(...counted.values)
      ).total
    return {
      items,
      total: count({ where, values }),
      usable: count(usable),
      nextCursor: last ? writePageCursor([last.capturedAt, 0, last.id]) : null
    }
  }

  /** The text of a copy that is still kept, for the person who saved it. */
  textOf(id: string): string | null {
    return this.kept(id)?.body ?? null
  }

  /** The approved bytes for a worker, or why it can't have them. Never a different revision. */
  usable({ id, revision, digest }: FrozenInputRef, withdrawals: number): UsableInput {
    const input = this.find(id, withdrawals)
    if (!input) {
      return { status: 'missing' }
    }
    if (input.revision !== revision || input.digest !== digest) {
      return { status: 'mismatch' }
    }
    if (input.state !== 'kept') {
      return { status: input.state }
    }
    const kept = this.kept(id)
    return kept && saltedDigest(kept.salt, kept.body) === digest
      ? { status: 'ok', input, salt: kept.salt, text: kept.body }
      : { status: 'mismatch' }
  }

  /** Erases the text. The digests stay, so someone who still has it can tell that it is the same. */
  delete(id: string): void {
    this.scope.db
      .prepare(
        `UPDATE frozen_inputs SET body = NULL, state = 'deleted'
         WHERE host_id = ? AND project_key = ? AND id = ? AND state = 'kept'`
      )
      .run(...this.project, id)
  }

  /** Whether opening it would write nothing, so a read needs no write lock. */
  isUseRecorded({ id, expiresAt }: FrozenInput, use: FrozenInputUse): boolean {
    const { db, now } = this.scope
    const { consumer, kind, placeId } = use
    const recent = db
      .prepare(
        `SELECT 1 FROM frozen_input_uses WHERE host_id = ? AND project_key = ? AND input_id = ?
           AND consumer = ? AND kind = ? AND place_id = ? AND last_at > ?`
      )
      .get(...this.project, id, consumer, kind, placeId, now() - USE_IS_FRESH_MS)
    return recent !== undefined && expiresAt - now() >= RENEWED_BELOW_MS
  }

  /** Says who opened it, and keeps it for longer. It doesn't say that a worker got the text. */
  recordUse({ id, expiresAt }: FrozenInput, use: FrozenInputUse): void {
    const { db, now } = this.scope
    const { consumer, kind, placeId, name } = use
    const at = now()
    db.prepare(
      `INSERT INTO frozen_input_uses(host_id, project_key, input_id, consumer, kind, place_id, name,
         first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET name = excluded.name, last_at = excluded.last_at`
    ).run(...this.project, id, consumer, kind, placeId, name, at, at)
    if (expiresAt - at < RENEWED_BELOW_MS) {
      this.keepUntil(id, at + KEPT_FOR_MS)
    }
  }

  /** Oldest first, for each of these copies. */
  usesOf(ids: string[]): RecordedUse[] {
    return this.scope.db
      .prepare(
        `SELECT input_id AS inputId, consumer, kind, place_id AS placeId, name, first_at AS firstAt,
           last_at AS lastAt FROM frozen_input_uses
         WHERE host_id = ? AND project_key = ? AND input_id IN (SELECT value FROM json_each(?))
         ORDER BY first_at, consumer, kind, place_id`
      )
      .all(...this.project, JSON.stringify(ids))
      .map((row) => useSchema.parse({ ...row }))
  }

  private get project(): [string, string] {
    return [OWNING_HOST, this.scope.projectKey]
  }

  /** Needs the host, the project, the time now and the current `withdrawals`, in this order. */
  private readonly usableNow = `host_id = ? AND project_key = ? AND state = 'kept'
    AND expires_at > ? AND withdrawals = ? AND withdrawn_at IS NULL`

  private find(id: string, withdrawals: number): FrozenInput | null {
    const row = this.scope.db
      .prepare(
        `SELECT ${COLUMNS} FROM frozen_inputs WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .get(...this.project, id)
    return row ? this.read(row, withdrawals) : null
  }

  private read(row: object, current: number): FrozenInput {
    const { source, hasResource, state, withdrawnAt, withdrawals, ...input } = rowSchema.parse({
      ...row
    })
    return {
      ...input,
      hasResource: hasResource === 1,
      source: frozenSourceSchema.parse(JSON.parse(source)),
      state: this.stateOf(state, input.expiresAt, withdrawnAt !== null || withdrawals !== current)
    }
  }

  private stateOf(
    state: 'kept' | 'expired' | 'deleted',
    expiresAt: number,
    isWithdrawn: boolean
  ): FrozenInputState {
    if (state === 'deleted') {
      return state
    }
    if (isWithdrawn) {
      return 'withdrawn'
    }
    return expiresAt <= this.scope.now() ? 'expired' : state
  }

  private kept(id: string): z.infer<typeof keptText> | null {
    const { db, now } = this.scope
    const row = db
      .prepare(
        `SELECT body, salt FROM frozen_inputs WHERE host_id = ? AND project_key = ? AND id = ?
           AND state = 'kept' AND expires_at > ?`
      )
      .get(...this.project, id, now())
    return row ? keptText.parse({ ...row }) : null
  }

  private keptCount(): number {
    const { db, now } = this.scope
    return countSchema.parse(
      db
        .prepare(
          `SELECT COUNT(*) AS total FROM frozen_inputs WHERE host_id = ? AND project_key = ?
             AND state = 'kept' AND expires_at > ?`
        )
        .get(...this.project, now())
    ).total
  }

  private keepUntil(id: string, expiresAt: number): void {
    this.scope.db
      .prepare(
        'UPDATE frozen_inputs SET expires_at = ? WHERE host_id = ? AND project_key = ? AND id = ?'
      )
      .run(expiresAt, ...this.project, id)
  }
}
