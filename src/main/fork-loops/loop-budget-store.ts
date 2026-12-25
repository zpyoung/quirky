import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  emptyBudget,
  foldBudget,
  type BudgetEvent,
  type BudgetGrantContent,
  type BudgetOutcome,
  type BudgetRecord,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import { LoopBudgetConfigSchema } from '../../shared/fork-loops/loop-budget-config'
import type { LoopBudgetEventView } from '../../shared/fork-loops/loop-budget-report'
import {
  loopBudgetTerms,
  MICROS_PER_DOLLAR,
  toMicros
} from '../../shared/fork-loops/loop-budget-terms'
import { LoopCapsSchema } from '../../shared/fork-loops/loop-types'
import type Database from '../sqlite/sync-database'
import { withEarlierSpending } from './loop-budget-carry'
import {
  budgetGrantFromJson,
  budgetRecordFromJson,
  budgetSourceFromJson,
  underLimits
} from './loop-budget-records'
import {
  LOOP_ALLOWANCE_ID,
  loopBudgetTotals,
  withLoopTerms,
  type LoopBudgetRead,
  type LoopOperationNote,
  type StoredLoopOperation
} from './loop-budget-state'
import { nestedAtWork } from './loop-nested-work-store'
import { LOOP_READ_COLUMNS, LoopStoreError, toStoredLoop, type StoredLoop } from './loop-database'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'

export const REFUSALS_KEPT = 200
/** Loops whose parsed ledger stays in memory; reading a long one again takes tens of ms. */
const LEDGERS_CACHED = 16

const AllowanceRowSchema = z.object({ allowance_json: z.string() })
const LimitSettingsSchema = z.object({
  caps: LoopCapsSchema,
  budget: LoopBudgetConfigSchema.optional()
})
const AllowanceSchema = z.object({
  state: z.enum(['open', 'closed']),
  /** New with every write, so a cached copy is known to be current. */
  revision: z.string().optional(),
  /** The limits a loop had when it stopped being adaptive, until it is adaptive again. */
  limitsWhenLeft: LimitSettingsSchema.optional()
})
const OperationRowSchema = z.object({
  op_id: z.string(),
  n: z.number().nullable(),
  attempt: z.number().nullable(),
  record_json: z.string(),
  explanation: z.string().nullable(),
  created_at: z.number()
})
const SourceRowSchema = z.object({ source_key: z.string(), source_json: z.string() })
const EventRowSchema = z.object({
  at: z.number(),
  kind: z.enum(['granted', 'refused']),
  by_kind: z.enum(['local-cli', 'desktop', 'paired-device', 'avatar', 'host', 'unknown']),
  grant_json: z.string().nullable(),
  detail: z.string()
})
const NextSeqSchema = z.object({ next: z.number() })

type LoopLimitSettings = z.infer<typeof LimitSettingsSchema>

/** A loop's ledger as its rows hold it, before the loop's current limits apply. */
type StoredLedger = Pick<BudgetState, 'sources' | 'grants'> & {
  phase: 'open' | 'closed'
  revision: string | undefined
  limitsWhenLeft: LoopLimitSettings | undefined
  records: Record<string, BudgetRecord>
  operations: StoredLoopOperation[]
}

type By = LoopBudgetEventView['by']

export type LoopBudgetTransaction = {
  readonly db: Database.Database
  /** As stored now, inside the transaction. */
  readonly loop: StoredLoop
  readonly state: BudgetState
  /** The rows this transaction started from. */
  readonly operations: readonly StoredLoopOperation[]
  /** What the last `leave` kept; undefined while the loop is adaptive. */
  readonly limitsWhenLeft: LoopLimitSettings | undefined
  /** Keeps the limits of a loop that stops being adaptive; undefined once it is adaptive again. */
  leave(limits: LoopLimitSettings | undefined): void
  fold(event: BudgetEvent, note?: LoopOperationNote): BudgetOutcome
  /** Replaces the state with one derived from it outside the SDK's admission rules. */
  replace(state: BudgetState, note?: { opId: string } & LoopOperationNote): void
  granted(grant: BudgetGrantContent | null, detail: string, by: By): void
  refused(detail: string): void
}

type LedgerRead = Omit<LoopBudgetRead, 'atWork'>

function readUnderTerms(stored: StoredLedger, loop: StoredLoop): LedgerRead {
  const { limits } = loopBudgetTerms(loop.config)
  const { records, sources, grants, phase, operations } = stored
  const state = {
    ...emptyBudget(),
    sources,
    grants,
    operations: Object.fromEntries(
      Object.entries(records).map(([opId, record]) => [opId, underLimits(record, limits)])
    )
  }
  return { opened: true, state: withLoopTerms(state, loop, phase), operations }
}

/**
 * Keeps one loop's reservation ledger. Every change loads the state, folds it and saves it inside
 * one immediate transaction, so two connections can't both get the last allowance.
 */
export class LoopBudgetStore {
  private readonly ledgers = new Map<string, StoredLedger>()

  constructor(
    private readonly database: LoopRecordsDatabase,
    private readonly now: () => number = Date.now
  ) {}

  read(loop: StoredLoop): LoopBudgetRead {
    const db = this.database.connection()
    const loaded = {
      ...this.readStored(this.load(db, loop.id), loop),
      atWork: nestedAtWork(db, loop.id)
    }
    return loaded.opened
      ? loaded
      : { ...loaded, state: withEarlierSpending(db, loop, loaded, this.now()).state }
  }

  /** Whether the loop has a ledger, which a Standard loop never gets. */
  exists(loopId: string): boolean {
    return this.allowanceRow(this.database.connection(), loopId) !== undefined
  }

  /** Whether something is still reserved or sent. */
  holds(loopId: string): boolean {
    return (
      this.database
        .connection()
        .prepare(
          `SELECT 1 FROM loop_budget_operations
           WHERE loop_id = ? AND state IN ('reserved', 'dispatched') LIMIT 1`
        )
        .get(loopId) !== undefined
    )
  }

  /**
   * Also counts what the loop's row says was spent while no attempt was paid for, so the totals
   * saved to that row afterwards can't erase it.
   */
  update<T>(loopId: string, operation: (transaction: LoopBudgetTransaction) => T): T {
    return writeLoopRecords(this.database, (db) => {
      const row = db.prepare(`SELECT ${LOOP_READ_COLUMNS} FROM loops WHERE id = ?`).get(loopId)
      if (!row) {
        throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
      }
      const loop = toStoredLoop(row)
      const stored = this.load(db, loopId)
      const before = this.readStored(stored, loop)
      const notes = new Map<string, LoopOperationNote>()
      let { state } = before
      let limitsWhenLeft = stored?.limitsWhenLeft
      let hasGrant = false
      const now = this.now()
      const event = (kind: 'granted' | 'refused', detail: string, by: By, grant: string | null) =>
        this.appendEvent(db, loopId, { at: now, kind, detail, by, grant })
      const transaction: LoopBudgetTransaction = {
        db,
        loop,
        operations: before.operations,
        get state() {
          return state
        },
        get limitsWhenLeft() {
          return limitsWhenLeft
        },
        leave: (limits) => {
          limitsWhenLeft = limits
        },
        fold: (budgetEvent, note) => {
          const folded = foldBudget(state, budgetEvent)
          state = folded.state
          if (note && folded.outcome.ok && budgetEvent.type === 'reserve') {
            notes.set(budgetEvent.operation.opId, note)
          }
          return folded.outcome
        },
        replace: (next, note) => {
          state = next
          if (note) {
            notes.set(note.opId, note)
          }
        },
        granted: (grant, detail, by) => {
          hasGrant = true
          event('granted', detail, by, grant && JSON.stringify({ ...grant, at: now }))
        },
        refused: (detail) => event('refused', detail, 'host', null)
      }
      if (!before.opened || loop.config.adaptive) {
        const opening = withEarlierSpending(db, loop, before, now)
        state = opening.state
        opening.notes.forEach((note, opId) => notes.set(opId, note))
      }
      const result = operation(transaction)
      const isLeft = limitsWhenLeft !== stored?.limitsWhenLeft
      if (!before.opened || isLeft || hasGrant || state !== before.state) {
        const ledger = this.save(db, loop, { stored, before, state, notes, limitsWhenLeft })
        this.remember(loopId, hasGrant ? null : ledger)
      }
      return result
    })
  }

  addExternalWait(loopId: string, ms: number): void {
    writeLoopRecords(this.database, (db) =>
      db
        .prepare('UPDATE loops SET external_wait_ms = external_wait_ms + ? WHERE id = ?')
        .run(Math.round(ms), loopId)
    )
  }

  /** Newest first. */
  events(loopId: string): LoopBudgetEventView[] {
    return this.database
      .connection()
      .prepare(
        `SELECT at, kind, by_kind, grant_json, detail FROM loop_budget_events
         WHERE loop_id = ? ORDER BY seq DESC`
      )
      .all(loopId)
      .map((raw) => {
        const { at, kind, detail, by_kind: by } = EventRowSchema.parse(raw)
        return { at, kind, detail, by }
      })
  }

  private allowanceRow(db: Database.Database, loopId: string): unknown {
    return db
      .prepare(
        'SELECT allowance_json FROM loop_budget_allowances WHERE loop_id = ? AND allowance_id = ?'
      )
      .get(loopId, LOOP_ALLOWANCE_ID)
  }

  /** Null until the loop's first write. */
  private load(db: Database.Database, loopId: string): StoredLedger | null {
    const allowance = this.allowanceRow(db, loopId)
    if (allowance === undefined) {
      return null
    }
    const {
      state: phase,
      revision,
      limitsWhenLeft
    } = AllowanceSchema.parse(JSON.parse(AllowanceRowSchema.parse(allowance).allowance_json))
    const cached = this.ledgers.get(loopId)
    if (cached && revision !== undefined && cached.revision === revision) {
      return cached
    }
    const rows = db
      .prepare(
        `SELECT op_id, n, attempt, record_json, explanation, created_at
         FROM loop_budget_operations WHERE loop_id = ? ORDER BY created_at ASC, rowid ASC`
      )
      .all(loopId)
      .map((raw) => OperationRowSchema.parse(raw))
    const sources = db
      .prepare('SELECT source_key, source_json FROM loop_budget_sources WHERE loop_id = ?')
      .all(loopId)
      .map((raw) => SourceRowSchema.parse(raw))
    const grants = db
      .prepare(
        `SELECT at, kind, by_kind, grant_json, detail FROM loop_budget_events
         WHERE loop_id = ? AND grant_json IS NOT NULL ORDER BY seq ASC`
      )
      .all(loopId)
      .flatMap((raw) => {
        const { grant_json: grant } = EventRowSchema.parse(raw)
        return grant === null ? [] : [budgetGrantFromJson(grant)]
      })
    const ledger: StoredLedger = {
      phase,
      revision,
      limitsWhenLeft,
      records: Object.fromEntries(
        rows.map((row) => [row.op_id, budgetRecordFromJson(row.record_json)])
      ),
      sources: Object.fromEntries(
        sources.map((row) => [row.source_key, budgetSourceFromJson(row.source_json)])
      ),
      grants,
      operations: rows.map((row) => ({
        opId: row.op_id,
        n: row.n,
        attempt: row.attempt,
        explanation: row.explanation,
        createdAt: row.created_at
      }))
    }
    this.remember(loopId, ledger)
    return ledger
  }

  /** The newest revision wins; one that was rolled back matches no row and is read again. */
  private remember(loopId: string, ledger: StoredLedger | null): void {
    this.ledgers.delete(loopId)
    if (ledger) {
      this.ledgers.set(loopId, ledger)
    }
    const [oldest] = this.ledgers.keys()
    if (oldest !== undefined && this.ledgers.size > LEDGERS_CACHED) {
      this.ledgers.delete(oldest)
    }
  }

  private readStored(stored: StoredLedger | null, loop: StoredLoop): LedgerRead {
    return stored
      ? readUnderTerms(stored, loop)
      : { state: withLoopTerms(emptyBudget(), loop, 'open'), opened: false, operations: [] }
  }

  private save(
    db: Database.Database,
    loop: StoredLoop,
    change: {
      stored: StoredLedger | null
      before: LedgerRead
      state: BudgetState
      notes: ReadonlyMap<string, LoopOperationNote>
      limitsWhenLeft: LoopLimitSettings | undefined
    }
  ): StoredLedger {
    const { stored, before, state, notes, limitsWhenLeft } = change
    const phase = state.allowances[LOOP_ALLOWANCE_ID]?.state ?? 'open'
    const revision = randomUUID()
    db.prepare(
      `INSERT INTO loop_budget_allowances (loop_id, allowance_id, allowance_json) VALUES (?, ?, ?)
       ON CONFLICT (loop_id, allowance_id) DO UPDATE SET allowance_json = excluded.allowance_json`
    ).run(
      loop.id,
      LOOP_ALLOWANCE_ID,
      JSON.stringify({ state: phase, revision, ...(limitsWhenLeft ? { limitsWhenLeft } : {}) })
    )
    const createdAt = this.now()
    this.saveOperations(db, loop.id, before.state.operations, state.operations, notes, createdAt)
    const upsertSource = db.prepare(
      `INSERT INTO loop_budget_sources (loop_id, source_key, source_json) VALUES (?, ?, ?)
       ON CONFLICT (loop_id, source_key) DO UPDATE SET source_json = excluded.source_json`
    )
    for (const [key, source] of Object.entries(state.sources)) {
      if (before.state.sources[key] !== source) {
        upsertSource.run(loop.id, key, JSON.stringify(source))
      }
    }
    this.saveTotals(db, loop, before.state, state)
    const added = Object.keys(state.operations).flatMap((opId) => {
      const { n = null, attempt = null, explanation = null } = notes.get(opId) ?? {}
      return before.state.operations[opId] ? [] : [{ opId, n, attempt, explanation, createdAt }]
    })
    return {
      phase,
      revision,
      limitsWhenLeft,
      sources: state.sources,
      grants: state.grants,
      // a record nobody changed keeps its stored form, which the loop's limits may have reopened
      records: Object.fromEntries(
        Object.entries(state.operations).map(([opId, record]) => [
          opId,
          before.state.operations[opId] === record ? (stored?.records[opId] ?? record) : record
        ])
      ),
      operations: [
        ...before.operations.filter(({ opId }) => state.operations[opId]),
        ...added
      ].toSorted((a, b) => a.createdAt - b.createdAt)
    }
  }

  private saveOperations(
    db: Database.Database,
    loopId: string,
    before: Record<string, BudgetRecord>,
    after: Record<string, BudgetRecord>,
    notes: ReadonlyMap<string, LoopOperationNote>,
    now: number
  ): void {
    const upsert = db.prepare(
      `INSERT INTO loop_budget_operations
         (loop_id, op_id, n, attempt, state, record_json, rule_id, explanation, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (loop_id, op_id) DO UPDATE SET
         state = excluded.state, record_json = excluded.record_json, updated_at = excluded.updated_at`
    )
    for (const [opId, record] of Object.entries(after)) {
      if (before[opId] !== record) {
        const note = notes.get(opId)
        upsert.run(
          loopId,
          opId,
          note?.n ?? null,
          note?.attempt ?? null,
          record.state,
          JSON.stringify(record),
          note?.rule ?? null,
          note?.explanation ?? null,
          now,
          now
        )
      }
    }
    const remove = db.prepare('DELETE FROM loop_budget_operations WHERE loop_id = ? AND op_id = ?')
    for (const opId of Object.keys(before)) {
      if (!after[opId]) {
        remove.run(loopId, opId)
      }
    }
  }

  /** `loops` keeps copies for lists and older clients; a loop made Standard only gets the change. */
  private saveTotals(
    db: Database.Database,
    loop: StoredLoop,
    before: BudgetState,
    after: BudgetState
  ): void {
    const totals = loopBudgetTotals(after)
    const earlier = loopBudgetTotals(before)
    const spentMs = totals.activeMs.spent ?? 0
    const isAdaptive = loop.config.adaptive !== undefined
    const activeMs = isAdaptive ? spentMs : loop.activeMs + spentMs - (earlier.activeMs.spent ?? 0)
    const costMicros =
      totals.spentMicros === null
        ? null
        : isAdaptive
          ? totals.spentMicros
          : toMicros(loop.costUsd ?? 0) + totals.spentMicros - (earlier.spentMicros ?? 0)
    const costUsd = costMicros === null ? loop.costUsd : costMicros / MICROS_PER_DOLLAR
    if (activeMs !== loop.activeMs || costUsd !== loop.costUsd) {
      db.prepare('UPDATE loops SET active_ms = ?, cost_usd = ? WHERE id = ?').run(
        activeMs,
        costUsd,
        loop.id
      )
    }
  }

  private appendEvent(
    db: Database.Database,
    loopId: string,
    event: Omit<LoopBudgetEventView, 'by'> & { by: By; grant: string | null }
  ): void {
    const { next } = NextSeqSchema.parse(
      db
        .prepare(
          'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM loop_budget_events WHERE loop_id = ?'
        )
        .get(loopId)
    )
    db.prepare(
      `INSERT INTO loop_budget_events (loop_id, seq, at, kind, by_kind, grant_json, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(loopId, next, event.at, event.kind, event.by, event.grant, event.detail)
    if (event.kind === 'refused') {
      db.prepare(
        `DELETE FROM loop_budget_events WHERE loop_id = ? AND kind = 'refused' AND seq NOT IN (
           SELECT seq FROM loop_budget_events WHERE loop_id = ? AND kind = 'refused'
           ORDER BY seq DESC LIMIT ?)`
      ).run(loopId, loopId, REFUSALS_KEPT)
    }
  }
}
