import { z } from 'zod'
import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetEvent,
  type BudgetGrantContent,
  type BudgetOutcome,
  type BudgetRecord,
  type BudgetState,
  type BudgetSummary
} from '../../packages/plugin-sdk/budget-reservations'
import type { LoopBudgetEventView } from '../../shared/fork-loops/loop-budget-report'
import {
  loopBudgetTerms,
  MICROS_PER_DOLLAR,
  toMicros
} from '../../shared/fork-loops/loop-budget-terms'
import type Database from '../sqlite/sync-database'
import {
  LOOP_READ_COLUMNS,
  LoopStoreError,
  toStoredLoop,
  type LoopDatabase,
  type StoredLoop
} from './loop-database'
import {
  budgetGrantFromJson,
  budgetRecordFromJson,
  budgetSourceFromJson,
  underLimits
} from './loop-budget-records'

/** A loop has one allowance. Nested ones wait for work that shares it. */
export const LOOP_ALLOWANCE_ID = 'loop'
export const REFUSALS_KEPT = 200

const AllowanceRowSchema = z.object({ allowance_json: z.string() })
const AllowanceSchema = z.object({ state: z.enum(['open', 'closed']) })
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
const UnmeasuredIterationSchema = z.object({ n: z.number(), attempt: z.number() })

/** Which attempt an operation belongs to, and why it was funded. */
export type LoopOperationNote = {
  n: number | null
  attempt: number | null
  rule?: string
  explanation?: string
}

export type StoredLoopOperation = {
  opId: string
  n: number | null
  attempt: number | null
  explanation: string | null
  createdAt: number
}

export type LoopBudgetRead = {
  state: BudgetState
  /** False until the loop's first write; `state` is then what that write would open. */
  opened: boolean
  operations: readonly StoredLoopOperation[]
}

type By = LoopBudgetEventView['by']

export type LoopBudgetTransaction = {
  readonly db: Database.Database
  /** As stored now, inside the transaction. */
  readonly loop: StoredLoop
  readonly state: BudgetState
  /** The rows this transaction started from. */
  readonly operations: readonly StoredLoopOperation[]
  fold(event: BudgetEvent, note?: LoopOperationNote): BudgetOutcome
  /** Replaces the state with one derived from it outside the SDK's admission rules. */
  replace(state: BudgetState, note?: { opId: string } & LoopOperationNote): void
  granted(grant: BudgetGrantContent | null, detail: string, by: By): void
  refused(detail: string): void
}

function totalsOf(state: BudgetState): BudgetSummary {
  const totals = summarizeBudget(state, LOOP_ALLOWANCE_ID)
  if (!totals) {
    throw new Error('The loop budget has no allowance')
  }
  return totals
}

function withTerms(state: BudgetState, loop: StoredLoop, phase: 'open' | 'closed'): BudgetState {
  return {
    ...state,
    allowances: {
      [LOOP_ALLOWANCE_ID]: {
        id: LOOP_ALLOWANCE_ID,
        parentId: null,
        state: phase,
        ...loopBudgetTerms(loop.config),
        deadlineAt: null,
        opening: LOOP_ALLOWANCE_ID
      }
    }
  }
}

/** Runs `change` with no limits, for spending that has already happened. */
export function recordPastSpending(
  state: BudgetState,
  change: (state: BudgetState) => BudgetState
): BudgetState {
  const allowance = state.allowances[LOOP_ALLOWANCE_ID]
  if (!allowance) {
    throw new Error('The loop budget has no allowance')
  }
  const unlimited = { ...allowance, state: 'open' as const, limits: {}, strict: [] }
  const changed = change({ ...state, allowances: { [LOOP_ALLOWANCE_ID]: unlimited } })
  return { ...changed, allowances: state.allowances }
}

/** Folds events that must all be accepted; a refusal is a bug in the caller. */
export function foldAll(state: BudgetState, events: readonly BudgetEvent[]): BudgetState {
  return events.reduce((current, event) => {
    const { state: next, outcome } = foldBudget(current, event)
    if (!outcome.ok) {
      throw new Error(`Loop budget refused ${event.type}: ${outcome.reason}`)
    }
    return next
  }, state)
}

/** What the row says was spent, unless it is only this ledger's own total with its rounding. */
function rowMicros({ costUsd }: StoredLoop, spentMicros: number): number {
  return costUsd === null || costUsd === spentMicros / MICROS_PER_DOLLAR
    ? spentMicros
    : toMicros(costUsd)
}

/** How many unmeasured iterations earlier carried operations stand for, as their digests say. */
function unmeasuredAlreadyCarried(carried: readonly BudgetRecord[]): number {
  return carried.reduce(
    (sum, { request }) => sum + Number(/^unmeasured:(\d+)$/.exec(request.digest)?.[1] ?? 0),
    0
  )
}

/**
 * Carries over what a loop spent that its ledger never saw. An iteration whose cost nobody
 * measured leaves the operation uncertain, so a cost cap asks instead of counting it as free.
 */
function withEarlierSpending(
  db: Database.Database,
  loop: StoredLoop,
  { state, operations }: Pick<LoopBudgetRead, 'state' | 'operations'>,
  now: number
): { state: BudgetState; opId: string | null } {
  const totals = totalsOf(state)
  const iterations = Math.max(0, loop.iterationsCompleted - totals.iterations.used)
  const activeMs = Math.max(0, Math.round(loop.activeMs) - (totals.activeMs.spent ?? 0))
  const spentMicros = totals.spentMicros ?? 0
  const costMicros = Math.max(0, rowMicros(loop, spentMicros) - spentMicros)
  const carried = Object.values(state.operations).filter(({ request }) =>
    request.opId.startsWith(`loop:${loop.id}:carry:`)
  )
  const paid = new Set(operations.map(({ n, attempt }) => `${n}.${attempt}`))
  const unpaid = db
    .prepare(
      `SELECT n, attempt FROM iterations
       WHERE loop_id = ? AND ended_at IS NOT NULL AND prompt_sent <> '' AND cost_usd IS NULL`
    )
    .all(loop.id)
    .map((raw) => UnmeasuredIterationSchema.parse(raw))
    .filter(({ n, attempt }) => !paid.has(`${n}.${attempt}`))
  const unmeasured = Math.max(0, unpaid.length - unmeasuredAlreadyCarried(carried))
  if (iterations === 0 && activeMs === 0 && costMicros === 0 && unmeasured === 0) {
    return { state, opId: null }
  }
  const opId = `loop:${loop.id}:carry:r${carried.length}`
  const isKnown = unmeasured === 0
  const next = recordPastSpending(state, (unlimited) =>
    foldAll(unlimited, [
      {
        type: 'reserve',
        now,
        operation: {
          opId,
          digest: `unmeasured:${unmeasured}`,
          allowanceId: LOOP_ALLOWANCE_ID,
          kind: 'worker',
          pool: 'work',
          round: null,
          slots: 1,
          uses: { iterations },
          metered: true,
          bound: { costMicros: null, activeMs: null },
          boundKind: { costMicros: 'none', activeMs: 'none' }
        }
      },
      { type: 'dispatch', opId, now },
      { type: 'bind', opId, sourceKey: opId, baselineMicros: 0 },
      ...(costMicros === 0 && !isKnown
        ? []
        : [
            {
              type: 'observe' as const,
              sourceKey: opId,
              cumulativeMicros: costMicros,
              quality: isKnown ? ('estimated' as const) : ('partial' as const),
              final: isKnown,
              opId
            }
          ]),
      { type: 'finish', opId, quality: isKnown ? 'estimated' : 'partial', activeMs }
    ])
  )
  return { state: next, opId }
}

/**
 * Keeps one loop's reservation ledger. Every change loads the state, folds it and saves it inside
 * one immediate transaction, so two connections can't both get the last allowance.
 */
export class LoopBudgetStore {
  constructor(
    private readonly database: Pick<LoopDatabase, 'connection' | 'write'>,
    private readonly now: () => number = Date.now
  ) {}

  read(loop: StoredLoop): LoopBudgetRead {
    const db = this.database.connection()
    const loaded = this.load(db, loop)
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
    return this.database.write((db) => {
      const row = db.prepare(`SELECT ${LOOP_READ_COLUMNS} FROM loops WHERE id = ?`).get(loopId)
      if (!row) {
        throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
      }
      const loop = toStoredLoop(row)
      const before = this.load(db, loop)
      const notes = new Map<string, LoopOperationNote>()
      let { state } = before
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
        granted: (grant, detail, by) =>
          event('granted', detail, by, grant && JSON.stringify({ ...grant, at: now })),
        refused: (detail) => event('refused', detail, 'host', null)
      }
      if (!before.opened || loop.config.adaptive) {
        const opening = withEarlierSpending(db, loop, before, now)
        transaction.replace(
          opening.state,
          opening.opId === null
            ? undefined
            : {
                opId: opening.opId,
                n: null,
                attempt: null,
                explanation: 'Spent before the loop had a budget.'
              }
        )
      }
      const result = operation(transaction)
      this.save(db, loop, before, state, notes)
      return result
    })
  }

  addExternalWait(loopId: string, ms: number): void {
    this.database.write((db) =>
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

  private load(db: Database.Database, loop: StoredLoop): LoopBudgetRead {
    const allowance = this.allowanceRow(db, loop.id)
    if (allowance === undefined) {
      return { state: withTerms(emptyBudget(), loop, 'open'), opened: false, operations: [] }
    }
    const { state } = AllowanceSchema.parse(
      JSON.parse(AllowanceRowSchema.parse(allowance).allowance_json)
    )
    const rows = db
      .prepare(
        `SELECT op_id, n, attempt, record_json, explanation, created_at
         FROM loop_budget_operations WHERE loop_id = ? ORDER BY created_at ASC, rowid ASC`
      )
      .all(loop.id)
      .map((raw) => OperationRowSchema.parse(raw))
    const sources = db
      .prepare('SELECT source_key, source_json FROM loop_budget_sources WHERE loop_id = ?')
      .all(loop.id)
      .map((raw) => SourceRowSchema.parse(raw))
    const grants = db
      .prepare(
        `SELECT at, kind, by_kind, grant_json, detail FROM loop_budget_events
         WHERE loop_id = ? AND grant_json IS NOT NULL ORDER BY seq ASC`
      )
      .all(loop.id)
      .flatMap((raw) => {
        const { grant_json: grant } = EventRowSchema.parse(raw)
        return grant === null ? [] : [budgetGrantFromJson(grant)]
      })
    const { limits } = loopBudgetTerms(loop.config)
    return {
      opened: true,
      state: withTerms(
        {
          ...emptyBudget(),
          operations: Object.fromEntries(
            rows.map((row) => [
              row.op_id,
              underLimits(budgetRecordFromJson(row.record_json), limits)
            ])
          ),
          sources: Object.fromEntries(
            sources.map((row) => [row.source_key, budgetSourceFromJson(row.source_json)])
          ),
          grants
        },
        loop,
        state
      ),
      operations: rows.map((row) => ({
        opId: row.op_id,
        n: row.n,
        attempt: row.attempt,
        explanation: row.explanation,
        createdAt: row.created_at
      }))
    }
  }

  private save(
    db: Database.Database,
    loop: StoredLoop,
    before: LoopBudgetRead,
    state: BudgetState,
    notes: ReadonlyMap<string, LoopOperationNote>
  ): void {
    const phase = state.allowances[LOOP_ALLOWANCE_ID]?.state ?? 'open'
    if (!before.opened || phase !== before.state.allowances[LOOP_ALLOWANCE_ID]?.state) {
      db.prepare(
        `INSERT INTO loop_budget_allowances (loop_id, allowance_id, allowance_json) VALUES (?, ?, ?)
         ON CONFLICT (loop_id, allowance_id) DO UPDATE SET allowance_json = excluded.allowance_json`
      ).run(loop.id, LOOP_ALLOWANCE_ID, JSON.stringify({ state: phase }))
    }
    this.saveOperations(db, loop.id, before.state.operations, state.operations, notes)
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
  }

  private saveOperations(
    db: Database.Database,
    loopId: string,
    before: Record<string, BudgetRecord>,
    after: Record<string, BudgetRecord>,
    notes: ReadonlyMap<string, LoopOperationNote>
  ): void {
    const now = this.now()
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
    const totals = totalsOf(after)
    const earlier = totalsOf(before)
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
