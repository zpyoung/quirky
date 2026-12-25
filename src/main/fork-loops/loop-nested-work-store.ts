import { z } from 'zod'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'

/** Whom work is charged to: the loop, and its attempt or its race. */
export type LoopPayer = {
  loopId: string
  n: number | null
  attempt: number | null
  raceId: string | null
}

const OriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('plugin'),
    pluginKey: z.string(),
    projectKey: z.string(),
    operationId: z.string(),
    leaseId: z.string().nullable()
  }),
  z.object({ kind: z.literal('direct'), launchId: z.string() })
])
/** What asked for the agent. Asked twice, it names the same work. */
export type NestedOrigin = z.infer<typeof OriginSchema>

const AddressSchema = z.object({
  surface: z.enum(['chat', 'terminal']),
  sessionId: z.string(),
  handle: z.string(),
  paneKey: z.string().nullable(),
  workspaceId: z.string(),
  startedAt: z.string(),
  /** What it had cost before its loop paid for it. Absent for an agent that started from nothing. */
  before: z.object({ costUsd: z.number().nullable(), isPartial: z.boolean() }).optional()
})
export type NestedAddress = z.infer<typeof AddressSchema>

const SeenSchema = z.enum(['starting', 'working', 'waiting', 'idle', 'exited', 'unknown'])
export type NestedSeen = z.infer<typeof SeenSchema>

/** How the loop's stop went for one agent. An `unproven` one may still run. */
const StopSchema = z.enum(['requested', 'proven', 'unproven'])

const json = <T extends z.ZodType>(schema: T) =>
  z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(schema)

const PayerRowSchema = z.object({
  loop_id: z.string(),
  n: z.number().nullable(),
  attempt: z.number().nullable(),
  race_id: z.string().nullable()
})

function payerOfRow(row: z.infer<typeof PayerRowSchema>): LoopPayer {
  return { loopId: row.loop_id, n: row.n, attempt: row.attempt, raceId: row.race_id }
}

const SessionRowSchema = PayerRowSchema.extend({
  op_id: z.string(),
  origin_json: json(OriginSchema),
  address_json: json(AddressSchema).nullable(),
  agent: z.string(),
  model: z.string().nullable(),
  last_seen: SeenSchema,
  final_micros: z.number().nullable(),
  final_seen_at: z.number().nullable(),
  stop: StopSchema.nullable(),
  closed_at: z.number().nullable(),
  created_at: z.number()
}).transform((row) => ({
  ...payerOfRow(row),
  opId: row.op_id,
  origin: row.origin_json,
  /** Null until the start is confirmed. */
  address: row.address_json,
  agent: row.agent,
  model: row.model,
  lastSeen: row.last_seen,
  finalMicros: row.final_micros,
  finalSeenAt: row.final_seen_at,
  /** Null unless the loop was stopped at once. */
  stop: row.stop,
  /** Set once nothing the agent still does is charged to the loop. */
  closedAt: row.closed_at,
  createdAt: row.created_at
}))
export type NestedSession = z.infer<typeof SessionRowSchema>

export type NestedSessionPatch = Partial<
  Pick<NestedSession, 'address' | 'lastSeen' | 'finalMicros' | 'finalSeenAt' | 'stop' | 'closedAt'>
>

type ScopeRequest = { projectKey: string; operationId: string }

const COLUMNS = `loop_id, op_id, n, attempt, race_id, origin_json, address_json, agent, model, last_seen, final_micros,
  final_seen_at, stop, closed_at, created_at`

/** The operations of agents that still work or wait for someone. */
export function nestedAtWork(
  db: ReturnType<LoopRecordsDatabase['connection']>,
  loopId: string
): ReadonlySet<string> {
  const rows = db
    .prepare(
      `SELECT op_id FROM loop_nested_sessions
       WHERE loop_id = ? AND closed_at IS NULL AND last_seen IN ('starting', 'working', 'waiting')`
    )
    .all(loopId)
  return new Set(rows.map((row) => z.object({ op_id: z.string() }).parse(row).op_id))
}

/** Which pipeline scopes and which started agents belong to which loop. */
export class LoopNestedWorkStore {
  constructor(private readonly database: LoopRecordsDatabase) {}

  /** Saved before a scope is asked for, so a grant whose answer is lost still finds its loop. */
  saveScopeRequest({ projectKey, operationId }: ScopeRequest, payer: LoopPayer, at: number): void {
    const { loopId, n, attempt, raceId } = payer
    writeLoopRecords(this.database, (db) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO loop_nested_leases
             (project_key, operation_id, loop_id, n, attempt, race_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(projectKey, operationId, loopId, n, attempt, raceId, at)
    )
  }

  /** Ties the granted lease to the loop that asked for it. A lease keeps the first loop it got. */
  linkLease({ projectKey, operationId }: ScopeRequest, leaseId: string): void {
    if (this.hasScopeRequest({ projectKey, operationId })) {
      writeLoopRecords(this.database, (db) => {
        db.prepare(
          `UPDATE OR IGNORE loop_nested_leases SET lease_id = ?
           WHERE project_key = ? AND operation_id = ? AND lease_id IS NULL`
        ).run(leaseId, projectKey, operationId)
        this.dropScopeRequest({ projectKey, operationId })
      })
    }
  }

  /** Forgets a request that was granted nothing. */
  dropScopeRequest({ projectKey, operationId }: ScopeRequest): void {
    if (this.hasScopeRequest({ projectKey, operationId })) {
      writeLoopRecords(this.database, (db) =>
        db
          .prepare(
            `DELETE FROM loop_nested_leases
             WHERE project_key = ? AND operation_id = ? AND lease_id IS NULL`
          )
          .run(projectKey, operationId)
      )
    }
  }

  leasePayer(projectKey: string, leaseId: string): LoopPayer | null {
    const row = this.database
      .connection()
      .prepare(
        `SELECT loop_id, n, attempt, race_id FROM loop_nested_leases
         WHERE project_key = ? AND lease_id = ?`
      )
      .get(projectKey, leaseId)
    return row === undefined ? null : payerOfRow(PayerRowSchema.parse(row))
  }

  /** From here on nobody but the person who went on with the run pays for it. */
  releaseLease(projectKey: string, leaseId: string): void {
    writeLoopRecords(this.database, (db) =>
      db
        .prepare('DELETE FROM loop_nested_leases WHERE project_key = ? AND lease_id = ?')
        .run(projectKey, leaseId)
    )
  }

  session(loopId: string, opId: string): NestedSession | null {
    const [found = null] = this.sessions('loop_id = ? AND op_id = ?', [loopId, opId])
    return found
  }

  /** The agent that this very request asked for before, in whatever iteration. */
  sessionAskedBy(loopId: string, origin: NestedOrigin): NestedSession | null {
    const [found = null] = this.sessions('loop_id = ? AND origin_json = ?', [
      loopId,
      JSON.stringify(OriginSchema.parse(origin))
    ])
    return found
  }

  sessionsOf(loopId: string): NestedSession[] {
    return this.sessions('loop_id = ?', [loopId])
  }

  /** Every agent that is still followed, of one loop or of all. */
  openSessions(loopId?: string): NestedSession[] {
    return loopId === undefined
      ? this.sessions('closed_at IS NULL', [])
      : this.sessions('closed_at IS NULL AND loop_id = ?', [loopId])
  }

  addSession(session: NestedSession): void {
    writeLoopRecords(this.database, (db) =>
      db
        .prepare(
          `INSERT INTO loop_nested_sessions (${COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          session.loopId,
          session.opId,
          session.n,
          session.attempt,
          session.raceId,
          JSON.stringify(OriginSchema.parse(session.origin)),
          session.address && JSON.stringify(session.address),
          session.agent,
          session.model,
          session.lastSeen,
          session.finalMicros,
          session.finalSeenAt,
          session.stop,
          session.closedAt,
          session.createdAt
        )
    )
  }

  updateSession(
    { loopId, opId }: Pick<NestedSession, 'loopId' | 'opId'>,
    patch: NestedSessionPatch
  ): void {
    const current = this.session(loopId, opId)
    if (!current) {
      return
    }
    const next = { ...current, ...patch }
    writeLoopRecords(this.database, (db) =>
      db
        .prepare(
          `UPDATE loop_nested_sessions SET address_json = ?, last_seen = ?, final_micros = ?,
             final_seen_at = ?, stop = ?, closed_at = ?
           WHERE loop_id = ? AND op_id = ?`
        )
        .run(
          next.address && JSON.stringify(next.address),
          next.lastSeen,
          next.finalMicros,
          next.finalSeenAt,
          next.stop,
          next.closedAt,
          loopId,
          opId
        )
    )
  }

  removeSession({ loopId, opId }: Pick<NestedSession, 'loopId' | 'opId'>): void {
    writeLoopRecords(this.database, (db) =>
      db
        .prepare('DELETE FROM loop_nested_sessions WHERE loop_id = ? AND op_id = ?')
        .run(loopId, opId)
    )
  }

  private hasScopeRequest({ projectKey, operationId }: ScopeRequest): boolean {
    return (
      this.database
        .connection()
        .prepare(
          `SELECT 1 FROM loop_nested_leases
           WHERE project_key = ? AND operation_id = ? AND lease_id IS NULL`
        )
        .get(projectKey, operationId) !== undefined
    )
  }

  private sessions(where: string, values: readonly string[]): NestedSession[] {
    return this.database
      .connection()
      .prepare(`SELECT ${COLUMNS} FROM loop_nested_sessions WHERE ${where} ORDER BY rowid`)
      .all(...values)
      .map((row) => SessionRowSchema.parse(row))
  }
}
