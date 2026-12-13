// One attempt's reservation, run inside the ledger's IMMEDIATE transaction: authenticate its grant,
// bound its worst case at the grant's own prices, and check every period, shared and parent limit
// before recording it. Any doubt refuses the attempt.

import {
  MERCURY_SPEND_PERIOD_VALUES,
  type MercurySpendControls,
  type MercurySpendPeriod,
  type MercurySpendRefusal
} from '../../shared/mercury-spend'
import type Database from '../sqlite/sync-database'
import {
  MERCURY_SPEND_CHARGE,
  hashGrant,
  mercurySpendWindow,
  type GrantRow,
  type MercuryAttempt,
  type MercuryReservation,
  type MercurySpendScope
} from './mercury-spend-schema'
import {
  MERCURY_PRICE_BOOK,
  mercuryCallBoundMicros,
  mercuryModelPrice,
  type MercuryPriceBook
} from './mercury-spend-prices'

export type MercuryReservationContext = {
  holder: string
  now: () => number
  book: (version: string) => MercuryPriceBook | null
  controls: (profileKey: string) => MercurySpendControls
  limit: (scope: MercurySpendScope, period: MercurySpendPeriod) => number | null
  hasEnforcedLimit: (profileKey: string) => boolean
}

export function reserveMercuryAttempt(
  sql: Database.Database,
  context: MercuryReservationContext,
  attempt: MercuryAttempt,
  ownerTurn: (() => boolean) | undefined
): MercuryReservation {
  const refuse = (reason: MercurySpendRefusal): MercuryReservation => ({ ok: false, reason })
  const existing = sql
    .prepare('SELECT 1 FROM spend_attempts WHERE attempt_id = ?')
    .get(attempt.attemptId)
  if (existing) {
    return refuse('attempt-reused')
  }
  let grant: GrantRow | null = null
  if (attempt.grantToken === null) {
    if (!ownerTurn?.()) {
      return refuse('grant-missing')
    }
  } else {
    grant = readGrant(sql, hashGrant(attempt.grantToken))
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
  }
  if (context.controls(attempt.profileKey).paused) {
    return refuse('paused')
  }
  const version = grant?.price_version ?? MERCURY_PRICE_BOOK.version
  const book = context.book(version)
  const price = book ? mercuryModelPrice(book, attempt.model) : null
  if (!book || !price) {
    return refuse('price-unavailable')
  }
  if (attempt.shape === null) {
    return refuse('bound-unavailable')
  }
  const bound = mercuryCallBoundMicros(price, attempt.shape)
  if (grant?.trigger === 'unattended' && !context.hasEnforcedLimit(attempt.profileKey)) {
    return refuse('no-limit')
  }
  const now = context.now()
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
  if (grant && exceedsGrantCaps(sql, grant.grant_hash, bound)) {
    return refuse('parent-limit-reached')
  }
  sql
    .prepare(
      'INSERT INTO spend_attempts (attempt_id, call_id, call_kind, parent_call_id, grant_hash, profile_key, ' +
        'launch_id, holder, model, price_version, currency, provider, reserved_micros, state, created_ms) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)"
    )
    .run(
      attempt.attemptId,
      attempt.callId,
      attempt.callKind,
      attempt.parentCallId,
      grant?.grant_hash ?? null,
      attempt.profileKey,
      attempt.launchId,
      context.holder,
      attempt.model,
      book.version,
      book.currency,
      book.provider,
      bound,
      now
    )
  return { ok: true, attemptId: attempt.attemptId, reservedMicros: bound }
}

/** Whether `bound` more would take this grant or any grant above it past its cap. */
function exceedsGrantCaps(sql: Database.Database, grantHash: string, bound: number): boolean {
  const chain = sql
    .prepare(
      'WITH RECURSIVE up (grant_hash, parent_grant_hash, cap_micros) AS (' +
        'SELECT grant_hash, parent_grant_hash, cap_micros FROM spend_grants WHERE grant_hash = ? ' +
        'UNION ALL SELECT g.grant_hash, g.parent_grant_hash, g.cap_micros FROM spend_grants g ' +
        'JOIN up ON g.grant_hash = up.parent_grant_hash) SELECT grant_hash, cap_micros FROM up'
    )
    .all(grantHash)
  for (const link of chain) {
    if (link.cap_micros === null) {
      continue
    }
    const used = sql
      .prepare(
        'WITH RECURSIVE down (grant_hash) AS (SELECT ? UNION ALL SELECT g.grant_hash FROM spend_grants g ' +
          `JOIN down ON g.parent_grant_hash = down.grant_hash) SELECT COALESCE(SUM(${MERCURY_SPEND_CHARGE}), 0) AS used ` +
          'FROM spend_attempts WHERE grant_hash IN (SELECT grant_hash FROM down)'
      )
      .get(String(link.grant_hash))
    if (Number(used?.used ?? 0) + bound > Number(link.cap_micros)) {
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
        'price_version, state FROM spend_grants WHERE grant_hash = ?'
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
    state: String(row.state)
  }
}
