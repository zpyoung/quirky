import { z } from 'zod'
import { OWNING_HOST } from '../resource-entry'
import { healthSchema, type Health } from '../source-health'
import type { StoreScope } from './resources-db'

const FIRST_WAIT_MS = 30_000
const LONGEST_WAIT_MS = 10 * 60_000

const rowSchema = z.object({
  resource_id: z.string(),
  state: z.string(),
  reason: z.string().nullable(),
  coverage: z.string(),
  observed_revision: z.string().nullable(),
  successor_json: z.string().nullable(),
  checked_at: z.number()
})

/** A checkout on another computer is out of reach but nothing is wrong with it. */
export const NEEDS_ATTENTION = `
  SELECT resource_id FROM resource_health
  WHERE host_id = ? AND project_key = ? AND (state IN ('changed', 'missing', 'superseded')
    OR (state = 'inaccessible' AND reason <> 'remote'))`

/** What the last check found, and how long a failing provider is left alone. */
export class HealthStore {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  of(ids: string[]): Map<string, Health> {
    const rows = this.scope.db
      .prepare(
        `SELECT * FROM resource_health WHERE host_id = ? AND project_key = ?
           AND resource_id IN (SELECT value FROM json_each(?))`
      )
      .all(OWNING_HOST, this.scope.projectKey, JSON.stringify(ids))
      .map((row) => rowSchema.parse(row))
    return new Map(
      rows.map((row) => [
        row.resource_id,
        healthSchema.parse({
          state: row.state,
          reason: row.reason,
          coverage: row.coverage,
          observedRevision: row.observed_revision,
          successor: row.successor_json === null ? null : JSON.parse(row.successor_json),
          checkedAt: row.checked_at
        })
      ])
    )
  }

  record(id: string, health: Health): void {
    const { db, projectKey, now } = this.scope
    db.prepare(
      `INSERT OR REPLACE INTO resource_health(host_id, project_key, resource_id, state, reason,
         coverage, observed_revision, successor_json, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      OWNING_HOST,
      projectKey,
      id,
      health.state,
      health.reason,
      health.coverage,
      health.observedRevision,
      health.successor && JSON.stringify(health.successor),
      health.checkedAt ?? now()
    )
  }

  /** How many resources in the project need someone to look at them. */
  attention(): number {
    const row = this.scope.db
      .prepare(`SELECT COUNT(*) AS total FROM (${NEEDS_ATTENTION})`)
      .get(OWNING_HOST, this.scope.projectKey)
    return z.object({ total: z.number() }).parse(row).total
  }

  /** The providers that failed too recently to be asked again. */
  waiting(): Set<string> {
    const { db, projectKey, now } = this.scope
    const rows = db
      .prepare(
        `SELECT plugin_key FROM provider_failures
         WHERE host_id = ? AND project_key = ? AND retry_at > ?`
      )
      .all(OWNING_HOST, projectKey, now())
    return new Set(rows.map((row) => z.object({ plugin_key: z.string() }).parse(row).plugin_key))
  }

  providerFailed(pluginKey: string): void {
    const { db, projectKey, now } = this.scope
    const row = db
      .prepare(
        `SELECT failures FROM provider_failures
         WHERE host_id = ? AND project_key = ? AND plugin_key = ?`
      )
      .get(OWNING_HOST, projectKey, pluginKey)
    const failures = (row ? z.object({ failures: z.number() }).parse(row).failures : 0) + 1
    const wait = Math.min(FIRST_WAIT_MS * 2 ** Math.min(failures - 1, 10), LONGEST_WAIT_MS)
    db.prepare('INSERT OR REPLACE INTO provider_failures VALUES (?, ?, ?, ?, ?)').run(
      OWNING_HOST,
      projectKey,
      pluginKey,
      failures,
      now() + wait
    )
  }

  providerAnswered(pluginKey: string): void {
    this.scope.db
      .prepare(
        'DELETE FROM provider_failures WHERE host_id = ? AND project_key = ? AND plugin_key = ?'
      )
      .run(OWNING_HOST, this.scope.projectKey, pluginKey)
  }

  /** The last notice that the owners of linked work have taken. */
  noticeOf(id: string): string | null {
    const row = this.scope.db
      .prepare(
        'SELECT notice FROM owner_notices WHERE host_id = ? AND project_key = ? AND resource_id = ?'
      )
      .get(OWNING_HOST, this.scope.projectKey, id)
    return row ? z.object({ notice: z.string() }).parse(row).notice : null
  }

  /** The resource can have been removed while its owners were told. */
  noticeTaken(id: string, notice: string): void {
    this.scope.db
      .prepare(
        `INSERT OR REPLACE INTO owner_notices(host_id, project_key, resource_id, notice)
         SELECT host_id, project_key, id, ? FROM resources
         WHERE host_id = ? AND project_key = ? AND id = ?`
      )
      .run(notice, OWNING_HOST, this.scope.projectKey, id)
  }
}
