// The durable record every billable Mercury call is reserved in before it is sent. One SQLite file
// beside the profile stores holds limits, admission grants and one row per outbound attempt, and
// every reservation runs inside one IMMEDIATE transaction, so two owners, two processes or a restart
// can never both spend the last of a limit.

import { randomBytes, randomUUID } from 'node:crypto'
import { namesSpendHolderProcess } from './mercury-spend-holder-process'
import type { MercuryBilling, MercuryProvider } from '../../shared/mercury-connections'
import {
  MERCURY_SPEND_PERIOD_VALUES,
  type MercurySpendControls,
  type MercurySpendPeriod,
  type MercurySpendPeriodTotals,
  type MercurySpendRefusal
} from '../../shared/mercury-spend'
import { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import { withImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import { MercuryDispatchOriginStore } from './mercury-dispatch-origin-store'
import type { MercuryObservedUsage } from './mercury-spend-gate'
import {
  MERCURY_PRICE_BOOK,
  resolveMercuryGrantPrice,
  type MercuryPriceBook
} from './mercury-spend-prices'
import {
  hasGrantCap,
  readGrant,
  readMercuryAttempt,
  reserveMercuryAttempt,
  settleMercuryAttempt,
  type MercuryReservationContext
} from './mercury-spend-reservation'
import {
  MERCURY_SPEND_CHARGE,
  MERCURY_SPEND_HOLDER_STALE_MS,
  MERCURY_SPEND_SCHEMA_V1,
  MERCURY_SPEND_SCHEMA_V2,
  MERCURY_SPEND_SCHEMA_V3,
  MERCURY_SPEND_SCHEMA_V4,
  MERCURY_SPEND_SCHEMA_VERSION,
  hashGrant,
  limitKey,
  mercurySpendWindow,
  type MercuryAttempt,
  type MercuryAttemptRecord,
  type MercuryGrant,
  type MercuryGrantRequest,
  type MercuryReservation,
  type MercurySpendScope,
  type MercuryUnresolvedSpend
} from './mercury-spend-schema'

export type {
  MercuryAttempt,
  MercuryAttemptRecord,
  MercuryCallKind,
  MercuryGrant,
  MercuryGrantRequest,
  MercuryReservation,
  MercurySpendScope,
  MercurySpendTrigger,
  MercuryUnresolvedSpend
} from './mercury-spend-schema'
export {
  MERCURY_SPEND_HOLDER_STALE_MS,
  hashGrant,
  mercurySpendWindow
} from './mercury-spend-schema'

const BUSY_TIMEOUT_MS = 5_000
/** The wait holds up the whole app, so what a later heartbeat can finish waits only this long. */
const CLOSING_BUSY_TIMEOUT_MS = 250

export type MercurySpendLedgerOptions = {
  /** The Mercury root; ':memory:' for tests. */
  directory: string
  now?: () => number
  /** Names the process that spends; one without a process in it is judged by lateness alone. */
  holder?: string
  /** The prices new grants take; the shipped list prices unless a test names others. */
  priceBook?: MercuryPriceBook
  /** Earlier price books, so admissions granted before a price change settle at their own prices. */
  priceBooks?: readonly MercuryPriceBook[]
}

export class MercurySpendLedger {
  readonly holder: string
  private readonly database: ScopedSqliteDatabase
  private readonly now: () => number
  private readonly current: MercuryPriceBook
  private readonly books: readonly MercuryPriceBook[]
  /** Who each message bound for a Mercury chat is from, kept in this record's transactions. */
  readonly origins: MercuryDispatchOriginStore

  constructor(options: MercurySpendLedgerOptions) {
    this.now = options.now ?? Date.now
    this.holder = options.holder ?? randomUUID()
    this.current = options.priceBook ?? MERCURY_PRICE_BOOK
    this.books = [this.current, ...(options.priceBooks ?? [])]
    this.database = new ScopedSqliteDatabase({
      profileDirectory: options.directory,
      supportsInMemory: true,
      subdirectory: 'spend',
      filename: 'spend.db',
      schemaVersion: MERCURY_SPEND_SCHEMA_VERSION,
      migrations: [
        MERCURY_SPEND_SCHEMA_V1,
        MERCURY_SPEND_SCHEMA_V2,
        MERCURY_SPEND_SCHEMA_V3,
        MERCURY_SPEND_SCHEMA_V4
      ],
      busyTimeoutMs: BUSY_TIMEOUT_MS,
      missingDirectoryMessage: 'Mercury has no data folder for its spending record.',
      readOnlyMessage: "Mercury's spending record is newer than this Quirky; no call is sent."
    })
    this.origins = new MercuryDispatchOriginStore({
      write: (operation) => this.write(() => operation(this.sql())),
      holder: this.holder,
      now: () => this.now()
    })
  }

  get priceVersion(): string {
    return this.current.version
  }

  /** Holders too late to be sure of that name their process, so somebody can ask whether it runs. */
  lateProcessHolders(): string[] {
    return this.lateHolders().filter(namesSpendHolderProcess)
  }

  private lateHolders(): string[] {
    return this.sql()
      .prepare('SELECT holder FROM spend_holders WHERE heartbeat_ms < ?')
      .all(this.now() - MERCURY_SPEND_HOLDER_STALE_MS)
      .map((row) => String(row.holder))
  }

  /** Registers this process and turns every reservation a vanished holder left into uncertainty.
   *  A late holder that names its process counts as vanished only when `vanished` has it. */
  heartbeat(vanished: ReadonlySet<string> = new Set()): number {
    return this.write(() => {
      const now = this.now()
      this.sql()
        .prepare(
          'INSERT INTO spend_holders (holder, heartbeat_ms) VALUES (?, ?) ' +
            'ON CONFLICT (holder) DO UPDATE SET heartbeat_ms = excluded.heartbeat_ms'
        )
        .run(this.holder, now)
      const drop = this.sql().prepare('DELETE FROM spend_holders WHERE holder = ?')
      this.lateHolders()
        .filter((holder) => vanished.has(holder) || !namesSpendHolderProcess(holder))
        .forEach((holder) => drop.run(holder))
      // a vanished holder's grants died with its memory, and its calls may still have billed
      this.sql()
        .prepare(
          "UPDATE spend_grants SET state = 'closed', closed_ms = ? WHERE state = 'open' " +
            'AND holder NOT IN (SELECT holder FROM spend_holders)'
        )
        .run(now)
      return Number(
        this.sql()
          .prepare(
            "UPDATE spend_attempts SET state = 'uncertain' WHERE state = 'reserved' " +
              'AND holder NOT IN (SELECT holder FROM spend_holders)'
          )
          .run().changes
      )
    })
  }

  /** Leaves the record without settling: whatever is still reserved stays counted as uncertain. */
  release(): void {
    try {
      this.write(() => {
        this.sql()
          .prepare(
            "UPDATE spend_grants SET state = 'closed', closed_ms = ? WHERE state = 'open' AND holder = ?"
          )
          .run(this.now(), this.holder)
        this.sql()
          .prepare(
            "UPDATE spend_attempts SET state = 'uncertain' WHERE state = 'reserved' AND holder = ?"
          )
          .run(this.holder)
        this.sql().prepare('DELETE FROM spend_holders WHERE holder = ?').run(this.holder)
      }, CLOSING_BUSY_TIMEOUT_MS)
    } finally {
      this.database.close()
    }
  }

  limit(scope: MercurySpendScope, period: MercurySpendPeriod): number | null {
    const row = this.sql()
      .prepare(
        'SELECT amount_micros FROM spend_limits WHERE scope = ? AND profile_key = ? AND period = ? ' +
          'AND currency = ? AND provider = ?'
      )
      .get(...limitKey(scope, period))
    return row ? Number(row.amount_micros) : null
  }

  /** Sets or removes a limit you chose; refused when it no longer reads what you reviewed. */
  setLimit(
    scope: MercurySpendScope,
    period: MercurySpendPeriod,
    amountMicros: number | null,
    expectedMicros: number | null
  ): boolean {
    return this.write(() => {
      if (this.limit(scope, period) !== expectedMicros) {
        return false
      }
      if (amountMicros === null) {
        this.sql()
          .prepare(
            'DELETE FROM spend_limits WHERE scope = ? AND profile_key = ? AND period = ? ' +
              'AND currency = ? AND provider = ?'
          )
          .run(...limitKey(scope, period))
      } else {
        this.sql()
          .prepare(
            'INSERT INTO spend_limits (scope, profile_key, period, currency, provider, amount_micros, updated_ms) ' +
              'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (scope, profile_key, period, currency, provider) ' +
              'DO UPDATE SET amount_micros = excluded.amount_micros, updated_ms = excluded.updated_ms'
          )
          .run(...limitKey(scope, period), amountMicros, this.now())
      }
      return true
    })
  }

  controls(profileKey: string): MercurySpendControls {
    const row = this.sql()
      .prepare(
        'SELECT paused, unattended, turn_limit_micros, hard_required, revision FROM spend_controls ' +
          'WHERE profile_key = ?'
      )
      .get(profileKey)
    return row
      ? {
          paused: row.paused === 1,
          unattended: row.unattended === 1,
          turnLimitMicros: row.turn_limit_micros === null ? null : Number(row.turn_limit_micros),
          hardRequired: row.hard_required === 1,
          revision: Number(row.revision)
        }
      : {
          paused: false,
          unattended: false,
          turnLimitMicros: null,
          hardRequired: false,
          revision: 0
        }
  }

  /** Records that this profile ran on an owner that meters every call; older owners are refused. */
  markHardRequired(profileKey: string): void {
    this.write(() => {
      const current = this.controls(profileKey)
      if (!current.hardRequired) {
        this.writeControls(profileKey, { ...current, hardRequired: true })
      }
    })
  }

  /** Applies your change to a profile's controls unless someone changed them since you read them. */
  setControls(
    profileKey: string,
    revision: number,
    change: Partial<Pick<MercurySpendControls, 'paused' | 'unattended' | 'turnLimitMicros'>>
  ): MercurySpendControls | null {
    return this.write(() => {
      const current = this.controls(profileKey)
      if (current.revision !== revision) {
        return null
      }
      return this.writeControls(profileKey, { ...current, ...change })
    })
  }

  private writeControls(profileKey: string, controls: MercurySpendControls): MercurySpendControls {
    const next = { ...controls, revision: controls.revision + 1 }
    this.sql()
      .prepare(
        'INSERT INTO spend_controls (profile_key, paused, unattended, turn_limit_micros, hard_required, ' +
          'revision, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (profile_key) DO UPDATE SET ' +
          'paused = excluded.paused, unattended = excluded.unattended, ' +
          'turn_limit_micros = excluded.turn_limit_micros, hard_required = excluded.hard_required, ' +
          'revision = excluded.revision, updated_ms = excluded.updated_ms'
      )
      .run(
        profileKey,
        next.paused ? 1 : 0,
        next.unattended ? 1 : 0,
        next.turnLimitMicros,
        next.hardRequired ? 1 : 0,
        next.revision,
        this.now()
      )
    return next
  }

  /** Whether any limit you set caps this profile, which unattended work requires. */
  hasEnforcedLimit(profileKey: string): boolean {
    return MERCURY_SPEND_PERIOD_VALUES.some(
      (period) =>
        this.limit({ scope: 'profile', profileKey }, period) !== null ||
        this.limit({ scope: 'shared' }, period) !== null
    )
  }

  /** Whether a token-billed connection has known rates (explicit or Anthropic list price). */
  hasKnownPrice(
    provider: MercuryProvider | undefined,
    model: string,
    billing: MercuryBilling | undefined
  ): boolean {
    return resolveMercuryGrantPrice(this.current, provider, model, billing).price !== null
  }

  /**
   * Mints the one grant an admission's calls may spend under. The token goes to the owner with the
   * submission and nowhere else; the record keeps only its hash.
   */
  mintGrant(request: MercuryGrantRequest): MercuryGrant | { refused: MercurySpendRefusal } {
    return this.write(() => {
      const controls = this.controls(request.profileKey)
      if (controls.paused) {
        return { refused: 'paused' }
      }
      if (request.parentGrantHash !== null && !readGrant(this.sql(), request.parentGrantHash)) {
        return { refused: 'parent-missing' }
      }
      const resolved = resolveMercuryGrantPrice(
        this.current,
        request.provider,
        request.model,
        request.billing
      )
      const isFlat = resolved.billingKind === 'flat'
      const capMicros = isFlat ? null : (request.capMicros ?? controls.turnLimitMicros)
      if (!isFlat) {
        if (request.trigger === 'unattended' && !this.hasEnforcedLimit(request.profileKey)) {
          return { refused: 'no-limit' }
        }
        if (resolved.price === null) {
          const limitApplies =
            resolved.requiresPriceAlways ||
            this.hasEnforcedLimit(request.profileKey) ||
            capMicros !== null ||
            (request.parentGrantHash !== null && hasGrantCap(this.sql(), request.parentGrantHash))
          if (limitApplies) {
            return { refused: 'price-unavailable' }
          }
        }
      }
      const token = randomBytes(32).toString('base64url')
      const grantHash = hashGrant(token)
      const result = this.sql()
        .prepare(
          'INSERT INTO spend_grants (grant_hash, profile_key, launch_id, holder, actor, role, trigger, ' +
            'session_id, submission_id, admission_id, assignment_id, parent_grant_hash, cap_micros, model, ' +
            'price_version, provider, billing_kind, rates_json, state, created_ms) ' +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?) " +
            // a send that never reached an admission or a call may be granted again, so a resend
            // of the same submission works; once either happened, its one allowance stands
            'ON CONFLICT (profile_key, session_id, submission_id) DO UPDATE SET ' +
            'grant_hash = excluded.grant_hash, launch_id = excluded.launch_id, holder = excluded.holder, ' +
            'actor = excluded.actor, role = excluded.role, trigger = excluded.trigger, ' +
            'assignment_id = excluded.assignment_id, parent_grant_hash = excluded.parent_grant_hash, ' +
            'cap_micros = excluded.cap_micros, model = excluded.model, ' +
            'price_version = excluded.price_version, provider = excluded.provider, ' +
            'billing_kind = excluded.billing_kind, rates_json = excluded.rates_json, ' +
            "state = 'open', created_ms = excluded.created_ms, " +
            'closed_ms = NULL WHERE spend_grants.admission_id IS NULL AND NOT EXISTS ' +
            '(SELECT 1 FROM spend_attempts WHERE spend_attempts.grant_hash = spend_grants.grant_hash) ' +
            'AND NOT EXISTS (SELECT 1 FROM spend_grants AS child ' +
            'WHERE child.parent_grant_hash = spend_grants.grant_hash)'
        )
        .run(
          grantHash,
          request.profileKey,
          request.launchId,
          this.holder,
          request.actor,
          request.role,
          request.trigger,
          request.sessionId,
          request.submissionId,
          request.assignmentId,
          request.parentGrantHash,
          capMicros,
          request.model,
          this.current.version,
          resolved.provider,
          resolved.billingKind,
          resolved.ratesJson,
          this.now()
        )
      if (Number(result.changes) === 0) {
        return { refused: 'attribution-mismatch' }
      }
      return { token, grantHash }
    })
  }

  /** Ties a grant to the admission the owner's receipt names; false when it already names another. */
  bindAdmission(grantHash: string, admissionId: string): boolean {
    return this.write(() => {
      const grant = readGrant(this.sql(), grantHash)
      if (!grant) {
        return false
      }
      if (grant.admission_id === null) {
        this.sql()
          .prepare('UPDATE spend_grants SET admission_id = ? WHERE grant_hash = ?')
          .run(admissionId, grantHash)
        return true
      }
      if (grant.admission_id === admissionId) {
        return true
      }
      this.closeGrantInTransaction(grantHash)
      return false
    })
  }

  closeGrant(grantHash: string): void {
    this.write(() => this.closeGrantInTransaction(grantHash))
  }

  /** Ends every grant a revoked route or a stopped owner held. */
  closeLaunch(launchId: string): void {
    this.write(() => {
      this.sql()
        .prepare(
          "UPDATE spend_grants SET state = 'closed', closed_ms = ? WHERE launch_id = ? AND state = 'open'"
        )
        .run(this.now(), launchId)
    }, CLOSING_BUSY_TIMEOUT_MS)
  }

  /** Reserves one attempt's worst-case cost against every limit it falls under, or refuses it. An
   *  attempt without a grant is always refused: every billable call names its admission. */
  reserve(attempt: MercuryAttempt): MercuryReservation {
    try {
      return this.write(() => reserveMercuryAttempt(this.sql(), this.context, attempt))
    } catch {
      return { ok: false, reason: 'ledger-unavailable' }
    }
  }

  /**
   * Settles an attempt once from the usage it reported. Missing usage leaves its whole bound
   * counted as uncertain, and a later settle with real usage may still resolve it.
   */
  settle(attemptId: string, usage: MercuryObservedUsage | null): void {
    this.write(() => {
      settleMercuryAttempt(this.sql(), this.context, attemptId, usage)
    })
  }

  attempt(attemptId: string): MercuryAttemptRecord | null {
    return readMercuryAttempt(this.sql(), attemptId)
  }

  /** The totals Settings shows for one profile, or for the shared limit when `profileKey` is null. */
  totals(profileKey: string | null): MercurySpendPeriodTotals[] {
    const now = this.now()
    return MERCURY_SPEND_PERIOD_VALUES.map((period) => {
      const { start, end } = mercurySpendWindow(period, now)
      const filter = profileKey === null ? '' : ' AND profile_key = ?'
      const row = this.sql()
        .prepare(
          `SELECT COALESCE(SUM(${MERCURY_SPEND_CHARGE}), 0) AS projected, ` +
            "COALESCE(SUM(CASE state WHEN 'settled' THEN settled_micros ELSE 0 END), 0) AS settled, " +
            "COALESCE(SUM(CASE state WHEN 'uncertain' THEN reserved_micros ELSE 0 END), 0) AS uncertain, " +
            "COALESCE(SUM(CASE state WHEN 'uncertain' THEN 1 ELSE 0 END), 0) AS uncertain_calls, " +
            "COALESCE(SUM(CASE WHEN cost_kind = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown_calls " +
            `FROM spend_attempts WHERE created_ms >= ? AND created_ms < ?${filter}`
        )
        .get(...(profileKey === null ? [start, end] : [start, end, profileKey]))
      const unknownCalls = Number(row?.unknown_calls ?? 0)
      return {
        period,
        windowStart: start,
        windowEnd: end,
        limitMicros: this.limit(
          profileKey === null ? { scope: 'shared' } : { scope: 'profile', profileKey },
          period
        ),
        settledMicros: Number(row?.settled ?? 0),
        projectedMicros: Number(row?.projected ?? 0),
        uncertainMicros: Number(row?.uncertain ?? 0),
        uncertainCalls: Number(row?.uncertain_calls ?? 0),
        ...(unknownCalls > 0 ? { unknownCost: true, unknownCalls } : {})
      }
    })
  }

  /**
   * Every call of one profile that holds spend without a settled cost, read from this record alone,
   * so no owner has to run. Each attempt counts once, whatever its usage said: one a vanished
   * process left reserved is uncertain here before any heartbeat turns it so.
   */
  unresolved(profileKey: string): MercuryUnresolvedSpend {
    const running = "a.state = 'reserved' AND h.holder IS NOT NULL"
    const row = this.sql()
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN ${running} THEN 1 ELSE 0 END), 0) AS in_flight, ` +
          `COALESCE(SUM(CASE WHEN ${running} THEN 0 ELSE 1 END), 0) AS uncertain, ` +
          'COALESCE(SUM(a.reserved_micros), 0) AS held, ' +
          "COALESCE(SUM(CASE WHEN a.cost_kind = 'unknown' THEN 1 ELSE 0 END), 0) AS unknown_calls " +
          'FROM spend_attempts a ' +
          'LEFT JOIN spend_holders h ON h.holder = a.holder AND h.heartbeat_ms >= ? ' +
          "WHERE a.profile_key = ? AND a.state IN ('reserved', 'uncertain')"
      )
      .get(this.now() - MERCURY_SPEND_HOLDER_STALE_MS, profileKey)
    const unknownCalls = Number(row?.unknown_calls ?? 0)
    return {
      inFlightCalls: Number(row?.in_flight ?? 0),
      uncertainCalls: Number(row?.uncertain ?? 0),
      heldMicros: Number(row?.held ?? 0),
      ...(unknownCalls > 0 ? { unknownCost: true } : {})
    }
  }

  /** When every limit this profile has used up, its own or the shared one, has room again; null
   *  while each limit it falls under still has some. Uncertain bounds count, so only the period
   *  ending frees them. */
  exhaustedUntil(profileKey: string): number | null {
    const reached = [...this.totals(profileKey), ...this.totals(null)].filter(
      (period) => period.limitMicros !== null && period.projectedMicros >= period.limitMicros
    )
    return reached.length === 0 ? null : Math.max(...reached.map((period) => period.windowEnd))
  }

  private closeGrantInTransaction(grantHash: string): void {
    this.sql()
      .prepare(
        "UPDATE spend_grants SET state = 'closed', closed_ms = ? WHERE grant_hash = ? AND state = 'open'"
      )
      .run(this.now(), grantHash)
  }

  private get context(): MercuryReservationContext {
    return {
      holder: this.holder,
      now: this.now,
      currentVersion: this.current.version,
      book: (version) => this.book(version),
      controls: (profileKey) => this.controls(profileKey),
      limit: (scope, period) => this.limit(scope, period),
      hasEnforcedLimit: (profileKey) => this.hasEnforcedLimit(profileKey)
    }
  }

  private book(version: string): MercuryPriceBook | null {
    return this.books.find((book) => book.version === version) ?? null
  }

  private sql(): Database.Database {
    return this.database.connection()
  }

  private write<T>(operation: () => T, busyTimeoutMs = BUSY_TIMEOUT_MS): T {
    this.database.assertWritable()
    this.sql().pragma(`busy_timeout = ${busyTimeoutMs}`)
    return withImmediateTransaction(this.sql(), operation)
  }
}
