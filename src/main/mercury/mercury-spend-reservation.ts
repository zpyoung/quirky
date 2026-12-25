// One attempt's reservation, run inside the ledger's IMMEDIATE transaction: authenticate its grant,
// bound its worst case at the grant's own prices, and check every period, shared and parent limit
// before recording it. Any doubt refuses the attempt.

import { MercuryProviderSchema } from '../../shared/mercury-connections'
import {
  MERCURY_SPEND_PERIOD_VALUES,
  type MercurySpendControls,
  type MercurySpendPeriod,
  type MercurySpendRefusal
} from '../../shared/mercury-spend'
import type { MercuryObservedUsage } from './mercury-spend-gate'
import type Database from '../sqlite/sync-database'
import {
  MERCURY_SPEND_CHARGE,
  hashGrant,
  mercurySpendWindow,
  type GrantRow,
  type MercuryAttempt,
  type MercuryAttemptRecord,
  type MercuryCostKind,
  type MercuryReservation,
  type MercurySpendScope
} from './mercury-spend-schema'
import {
  mercuryCallBoundMicros,
  mercuryModelPrice,
  mercuryUsageMicros,
  parseMercuryRatesJson,
  type MercuryPriceBook
} from './mercury-spend-prices'

export type MercuryReservationContext = {
  holder: string
  now: () => number
  currentVersion: string
  book: (version: string) => MercuryPriceBook | null
  controls: (profileKey: string) => MercurySpendControls
  limit: (scope: MercurySpendScope, period: MercurySpendPeriod) => number | null
  hasEnforcedLimit: (profileKey: string) => boolean
}

export function reserveMercuryAttempt(
  sql: Database.Database,
  context: MercuryReservationContext,
  attempt: MercuryAttempt
): MercuryReservation {
  const refuse = (reason: MercurySpendRefusal): MercuryReservation => ({ ok: false, reason })
  const existing = sql
    .prepare('SELECT 1 FROM spend_attempts WHERE attempt_id = ?')
    .get(attempt.attemptId)
  if (existing) {
    return refuse('attempt-reused')
  }
  if (attempt.grantToken === null) {
    return refuse('grant-missing')
  }
  const grant = readGrant(sql, hashGrant(attempt.grantToken))
  if (!grant) {
    return refuse('grant-unknown')
  }
  if (grant.state !== 'open') {
    return refuse('grant-closed')
  }
  if (
    grant.profile_key !== attempt.profileKey ||
    grant.launch_id !== attempt.launchId ||
    grant.session_id !== attempt.sessionId ||
    grant.model !== attempt.model ||
    attempt.admissionId === null ||
    (grant.admission_id !== null && grant.admission_id !== attempt.admissionId)
  ) {
    return refuse('attribution-mismatch')
  }
  if (grant.admission_id === null) {
    sql
      .prepare('UPDATE spend_grants SET admission_id = ? WHERE grant_hash = ?')
      .run(attempt.admissionId, grant.grant_hash)
  }
  if (attempt.callKind === 'delegate') {
    const parent = sql
      .prepare('SELECT 1 FROM spend_attempts WHERE grant_hash = ? AND call_id = ? LIMIT 1')
      .get(grant.grant_hash, attempt.parentCallId)
    if (!parent) {
      return refuse('parent-missing')
    }
  }
  const controls = context.controls(attempt.profileKey)
  if (controls.paused) {
    return refuse('paused')
  }
  const now = context.now()
  const version = grant.price_version ?? context.currentVersion
  const book = context.book(version)
  if (grant.billing_kind === 'flat') {
    return recordAttempt(sql, context, attempt, grant, {
      version: book?.version ?? version,
      currency: book?.currency ?? 'USD',
      bound: 0,
      costKind: 'flat',
      ratesJson: null,
      now
    })
  }
  if (grant.trigger === 'unattended' && !context.hasEnforcedLimit(attempt.profileKey)) {
    return refuse('no-limit')
  }
  const grantRates = parseMercuryRatesJson(grant.rates_json)
  const price =
    grantRates ??
    (grant.provider === 'anthropic' && book ? mercuryModelPrice(book, attempt.model) : null)
  if (!price) {
    if (
      context.hasEnforcedLimit(attempt.profileKey) ||
      controls.turnLimitMicros !== null ||
      hasGrantCap(sql, grant.grant_hash)
    ) {
      return refuse('price-unavailable')
    }
    return recordAttempt(sql, context, attempt, grant, {
      version: book?.version ?? version,
      currency: book?.currency ?? 'USD',
      bound: 0,
      costKind: 'unknown',
      ratesJson: null,
      now
    })
  }
  if (attempt.shape === null) {
    return refuse('bound-unavailable')
  }
  const bound = mercuryCallBoundMicros(price, attempt.shape)
  for (const period of MERCURY_SPEND_PERIOD_VALUES) {
    const { start } = mercurySpendWindow(period, now)
    const own = context.limit({ scope: 'profile', profileKey: attempt.profileKey }, period)
    if (own !== null && spent(sql, start, attempt.profileKey) + bound > own) {
      return refuse('limit-reached')
    }
    const shared = context.limit({ scope: 'shared' }, period)
    if (shared !== null && spent(sql, start, null) + bound > shared) {
      return refuse('limit-reached')
    }
  }
  const turnCap = grant.assignment_id === null ? controls.turnLimitMicros : null
  if (exceedsGrantCaps(sql, grant.grant_hash, bound, turnCap)) {
    return refuse('parent-limit-reached')
  }
  return recordAttempt(sql, context, attempt, grant, {
    version: book?.version ?? version,
    currency: book?.currency ?? 'USD',
    bound,
    costKind: 'priced',
    ratesJson: grant.rates_json,
    now
  })
}

function recordAttempt(
  sql: Database.Database,
  context: MercuryReservationContext,
  attempt: MercuryAttempt,
  grant: GrantRow,
  entry: {
    version: string
    currency: string
    bound: number
    costKind: MercuryCostKind
    ratesJson: string | null
    now: number
  }
): MercuryReservation {
  sql
    .prepare(
      'INSERT INTO spend_attempts (attempt_id, call_id, call_kind, parent_call_id, grant_hash, profile_key, ' +
        'launch_id, holder, model, price_version, currency, provider, reserved_micros, cost_kind, rates_json, ' +
        "state, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)"
    )
    .run(
      attempt.attemptId,
      attempt.callId,
      attempt.callKind,
      attempt.parentCallId,
      grant.grant_hash,
      attempt.profileKey,
      attempt.launchId,
      context.holder,
      attempt.model,
      entry.version,
      entry.currency,
      grant.provider,
      entry.bound,
      entry.costKind,
      entry.ratesJson,
      entry.now
    )
  return { ok: true, attemptId: attempt.attemptId, reservedMicros: entry.bound }
}

/** Whether `grantHash` or any grant above it carries a dollar cap. */
export function hasGrantCap(sql: Database.Database, grantHash: string): boolean {
  const row = sql
    .prepare(
      'WITH RECURSIVE up (grant_hash, parent_grant_hash, cap_micros) AS (' +
        'SELECT grant_hash, parent_grant_hash, cap_micros FROM spend_grants WHERE grant_hash = ? ' +
        'UNION ALL SELECT g.grant_hash, g.parent_grant_hash, g.cap_micros FROM spend_grants g ' +
        'JOIN up ON g.grant_hash = up.parent_grant_hash) ' +
        'SELECT 1 AS hit FROM up WHERE cap_micros IS NOT NULL LIMIT 1'
    )
    .get(grantHash)
  return row !== undefined
}

/** Whether `bound` more would take this grant or any grant above it past its cap. */
function exceedsGrantCaps(
  sql: Database.Database,
  grantHash: string,
  bound: number,
  turnCapMicros: number | null
): boolean {
  const chain = sql
    .prepare(
      'WITH RECURSIVE up (grant_hash, parent_grant_hash, cap_micros) AS (' +
        'SELECT grant_hash, parent_grant_hash, cap_micros FROM spend_grants WHERE grant_hash = ? ' +
        'UNION ALL SELECT g.grant_hash, g.parent_grant_hash, g.cap_micros FROM spend_grants g ' +
        'JOIN up ON g.grant_hash = up.parent_grant_hash) SELECT grant_hash, cap_micros FROM up'
    )
    .all(grantHash)
  for (const link of chain) {
    const storedCap = link.cap_micros === null ? null : Number(link.cap_micros)
    const cap =
      String(link.grant_hash) === grantHash && turnCapMicros !== null
        ? storedCap === null
          ? turnCapMicros
          : Math.min(storedCap, turnCapMicros)
        : storedCap
    if (cap === null) {
      continue
    }
    const used = sql
      .prepare(
        'WITH RECURSIVE down (grant_hash) AS (SELECT ? UNION ALL SELECT g.grant_hash FROM spend_grants g ' +
          `JOIN down ON g.parent_grant_hash = down.grant_hash) SELECT COALESCE(SUM(${MERCURY_SPEND_CHARGE}), 0) AS used ` +
          'FROM spend_attempts WHERE grant_hash IN (SELECT grant_hash FROM down)'
      )
      .get(String(link.grant_hash))
    if (Number(used?.used ?? 0) + bound > cap) {
      return true
    }
  }
  return false
}

function spent(sql: Database.Database, since: number, profileKey: string | null): number {
  const row =
    profileKey === null
      ? sql
          .prepare(
            `SELECT COALESCE(SUM(${MERCURY_SPEND_CHARGE}), 0) AS used FROM spend_attempts WHERE created_ms >= ?`
          )
          .get(since)
      : sql
          .prepare(
            `SELECT COALESCE(SUM(${MERCURY_SPEND_CHARGE}), 0) AS used FROM spend_attempts ` +
              'WHERE profile_key = ? AND created_ms >= ?'
          )
          .get(profileKey, since)
  return Number(row?.used ?? 0)
}

export function readGrant(sql: Database.Database, grantHash: string): GrantRow | null {
  const row = sql
    .prepare(
      'SELECT grant_hash, profile_key, launch_id, trigger, session_id, admission_id, model, ' +
        'price_version, state, provider, billing_kind, rates_json, assignment_id, cap_micros ' +
        'FROM spend_grants WHERE grant_hash = ?'
    )
    .get(grantHash)
  if (!row) {
    return null
  }
  return {
    grant_hash: String(row.grant_hash),
    profile_key: String(row.profile_key),
    launch_id: String(row.launch_id),
    trigger: String(row.trigger),
    session_id: String(row.session_id),
    admission_id: row.admission_id === null ? null : String(row.admission_id),
    model: String(row.model),
    price_version: String(row.price_version),
    state: String(row.state),
    provider: MercuryProviderSchema.parse(row.provider),
    billing_kind: String(row.billing_kind) === 'flat' ? 'flat' : 'token',
    rates_json: row.rates_json === null ? null : String(row.rates_json),
    assignment_id: row.assignment_id === null ? null : String(row.assignment_id),
    cap_micros: row.cap_micros === null ? null : Number(row.cap_micros)
  }
}

export function readMercuryAttempt(
  sql: Database.Database,
  attemptId: string
): MercuryAttemptRecord | null {
  const row = sql
    .prepare(
      'SELECT state, price_version, cost_kind, rates_json, reserved_micros, settled_micros, ' +
        'input_tokens, output_tokens, cache_read_tokens, cache_write_tokens ' +
        'FROM spend_attempts WHERE attempt_id = ?'
    )
    .get(attemptId)
  if (!row) {
    return null
  }
  const count = (value: unknown): number | null => (value === null ? null : Number(value))
  const state = String(row.state)
  const costKind = String(row.cost_kind)
  return {
    state: state === 'settled' || state === 'reserved' ? state : 'uncertain',
    priceVersion: String(row.price_version),
    costKind: costKind === 'priced' || costKind === 'flat' ? costKind : 'unknown',
    hasOwnRates: row.rates_json !== null,
    reservedMicros: Number(row.reserved_micros),
    settledMicros: count(row.settled_micros),
    usage: {
      inputTokens: count(row.input_tokens),
      outputTokens: count(row.output_tokens),
      cacheReadTokens: count(row.cache_read_tokens),
      cacheWriteTokens: count(row.cache_write_tokens)
    }
  }
}

/** Settle under the original grant's prices; incomplete observations retain their reservation. */
export function settleMercuryAttempt(
  sql: Database.Database,
  context: MercuryReservationContext,
  attemptId: string,
  usage: MercuryObservedUsage | null
): void {
  const row = sql
    .prepare(
      'SELECT price_version, model, provider, cost_kind, rates_json FROM spend_attempts ' +
        "WHERE attempt_id = ? AND holder = ? AND state IN ('reserved', 'uncertain')"
    )
    .get(attemptId, context.holder)
  if (!row) {
    return
  }
  const costKind = String(row.cost_kind)
  let amount: number | null = null
  if (costKind === 'flat' || costKind === 'unknown') {
    if (usage !== null && usage.inputTokens !== null && usage.outputTokens !== null) {
      amount = 0
    }
  } else {
    const rates = row.rates_json === null ? null : parseMercuryRatesJson(String(row.rates_json))
    const book = context.book(String(row.price_version))
    const price =
      rates ??
      (String(row.provider) === 'anthropic' && book
        ? mercuryModelPrice(book, String(row.model))
        : null)
    amount = price && usage ? mercuryUsageMicros(price, usage) : null
  }
  if (amount === null || usage === null) {
    sql.prepare("UPDATE spend_attempts SET state = 'uncertain' WHERE attempt_id = ?").run(attemptId)
    return
  }
  sql
    .prepare(
      "UPDATE spend_attempts SET state = 'settled', settled_micros = ?, input_tokens = ?, " +
        'output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, settled_ms = ? WHERE attempt_id = ?'
    )
    .run(
      amount,
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheWriteTokens,
      context.now(),
      attemptId
    )
}
