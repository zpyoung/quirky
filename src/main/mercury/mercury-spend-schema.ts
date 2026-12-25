// The spending record's schema, row shapes and calendar windows, shared by the ledger and the
// reservation it runs inside each transaction.

import { createHash } from 'node:crypto'
import type { MercuryBilling, MercuryProvider } from '../../shared/mercury-connections'
import type { MercurySpendPeriod, MercurySpendRefusal } from '../../shared/mercury-spend'
import type { MercuryObservedUsage } from './mercury-spend-gate'
import { MERCURY_PRICE_BOOK, type MercuryCallShape } from './mercury-spend-prices'

export const MERCURY_SPEND_SCHEMA_V1 = `
CREATE TABLE spend_limits (
  scope TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  period TEXT NOT NULL,
  currency TEXT NOT NULL,
  provider TEXT NOT NULL,
  amount_micros INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (scope, profile_key, period, currency, provider)
);
CREATE TABLE spend_controls (
  profile_key TEXT PRIMARY KEY,
  paused INTEGER NOT NULL,
  unattended INTEGER NOT NULL,
  turn_limit_micros INTEGER NULL,
  hard_required INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
CREATE TABLE spend_holders (
  holder TEXT PRIMARY KEY,
  heartbeat_ms INTEGER NOT NULL
);
CREATE TABLE spend_grants (
  grant_hash TEXT PRIMARY KEY,
  profile_key TEXT NOT NULL,
  launch_id TEXT NOT NULL,
  holder TEXT NOT NULL,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  trigger TEXT NOT NULL,
  session_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  admission_id TEXT NULL,
  assignment_id TEXT NULL,
  parent_grant_hash TEXT NULL REFERENCES spend_grants (grant_hash),
  cap_micros INTEGER NULL,
  model TEXT NOT NULL,
  price_version TEXT NOT NULL,
  state TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  closed_ms INTEGER NULL,
  UNIQUE (profile_key, session_id, submission_id)
);
CREATE INDEX spend_grants_open ON spend_grants (state, launch_id);
CREATE TABLE spend_attempts (
  attempt_id TEXT PRIMARY KEY,
  call_id TEXT NOT NULL,
  call_kind TEXT NOT NULL,
  parent_call_id TEXT NULL,
  grant_hash TEXT NULL REFERENCES spend_grants (grant_hash),
  profile_key TEXT NOT NULL,
  launch_id TEXT NOT NULL,
  holder TEXT NOT NULL,
  model TEXT NOT NULL,
  price_version TEXT NOT NULL,
  currency TEXT NOT NULL,
  provider TEXT NOT NULL,
  reserved_micros INTEGER NOT NULL,
  state TEXT NOT NULL,
  settled_micros INTEGER NULL,
  input_tokens INTEGER NULL,
  output_tokens INTEGER NULL,
  cache_read_tokens INTEGER NULL,
  cache_write_tokens INTEGER NULL,
  created_ms INTEGER NOT NULL,
  settled_ms INTEGER NULL
);
CREATE INDEX spend_attempts_profile ON spend_attempts (profile_key, created_ms);
CREATE INDEX spend_attempts_created ON spend_attempts (created_ms);
CREATE INDEX spend_attempts_grant ON spend_attempts (grant_hash, call_id);
CREATE INDEX spend_attempts_open ON spend_attempts (state, holder);
`

/** Who each message bound for a Mercury chat is from, as main verified it when it was sent. Only
 *  origin facts and identities live here, never a grant or token, so a queued message can be
 *  attributed after a restart without anything spendable outliving the process that minted it. */
export const MERCURY_SPEND_SCHEMA_V2 = `
CREATE TABLE spend_dispatch_origins (
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  store_generation INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NULL,
  reason TEXT NULL,
  assignment_id TEXT NULL,
  budget_ref TEXT NULL,
  marked_by TEXT NOT NULL,
  marked_ms INTEGER NOT NULL,
  claimed_as TEXT NULL,
  claimed_by TEXT NULL,
  claimed_ms INTEGER NULL,
  PRIMARY KEY (session_id, message_id, payload_sha256)
);
CREATE INDEX spend_dispatch_origins_marked ON spend_dispatch_origins (marked_ms);
`

/** The assignment attempt an unattended mark was made for, so a restart can't run a retired one. */
export const MERCURY_SPEND_SCHEMA_V3 = `
ALTER TABLE spend_dispatch_origins ADD COLUMN assignment_attempt INTEGER NULL;
`

/** Grant-bound provider, billing and custom rates, plus per-attempt cost kind so flat and
 *  unknown token costs stay distinct from priced zero while numeric columns remain whole micros. */
export const MERCURY_SPEND_SCHEMA_V4 = `
ALTER TABLE spend_grants ADD COLUMN provider TEXT NOT NULL DEFAULT 'anthropic';
ALTER TABLE spend_grants ADD COLUMN billing_kind TEXT NOT NULL DEFAULT 'token';
ALTER TABLE spend_grants ADD COLUMN rates_json TEXT NULL;
ALTER TABLE spend_attempts ADD COLUMN cost_kind TEXT NOT NULL DEFAULT 'priced';
ALTER TABLE spend_attempts ADD COLUMN rates_json TEXT NULL;
`

export const MERCURY_SPEND_SCHEMA_VERSION = 4
/** A holder that hasn't beaten in this long is gone: its reservations turn uncertain. */
export const MERCURY_SPEND_HOLDER_STALE_MS = 120_000
export const MERCURY_SPEND_CHARGE = `CASE state WHEN 'settled' THEN settled_micros ELSE reserved_micros END`

export type MercurySpendScope = { scope: 'profile'; profileKey: string } | { scope: 'shared' }

export type MercurySpendTrigger = 'owner' | 'unattended'

export type MercuryCostKind = 'priced' | 'flat' | 'unknown'

export type MercuryGrantRequest = {
  profileKey: string
  launchId: string
  actor: string
  /** `agent` is a chat agent whose models were approved on this host; it is no Mercury profile. */
  role: 'avatar' | 'bot' | 'agent'
  trigger: MercurySpendTrigger
  sessionId: string
  submissionId: string
  assignmentId: string | null
  /** The grant of the work that delegated this one, whose cap this one also spends within. */
  parentGrantHash: string | null
  /** Only for an assignment's own budget; the profile's turn limit applies when null. */
  capMicros: number | null
  model: string
  /** Grant-bound provider; defaults to 'anthropic' on legacy callers. */
  provider?: MercuryProvider
  /** Grant-bound billing; when omitted, legacy Anthropic price-book rules apply. */
  billing?: MercuryBilling
}

export type MercuryGrant = { token: string; grantHash: string }

/** A profile's calls that hold spend without a settled cost, over all time, one per attempt. */
export type MercuryUnresolvedSpend = {
  /** Reserved by a process that is still running; they settle when their call ends. */
  inFlightCalls: number
  /** Ended without usage, cut off, or left by a process that vanished. Never released. */
  uncertainCalls: number
  /** The bounds both kinds still count against every limit. */
  heldMicros: number
  /** True when one or more unresolved calls had unavailable token rates. */
  unknownCost?: boolean
}

export type MercuryCallKind = 'turn' | 'compaction' | 'delegate'

/** One outbound attempt, as the relay authenticated it. */
export type MercuryAttempt = {
  profileKey: string
  launchId: string
  /** Null when the owner sent no grant: then only `ownerTurn` can authorize the attempt. */
  grantToken: string | null
  sessionId: string | null
  admissionId: string | null
  callId: string
  attemptId: string
  callKind: MercuryCallKind
  parentCallId: string | null
  model: string
  shape: MercuryCallShape | null
}

/** One attempt as it now stands in the record. */
export type MercuryAttemptRecord = {
  state: 'reserved' | 'uncertain' | 'settled'
  priceVersion: string
  costKind: MercuryCostKind
  /** True when the rates came from the person rather than the price book. */
  hasOwnRates: boolean
  reservedMicros: number
  settledMicros: number | null
  usage: MercuryObservedUsage
}

export type MercuryReservation =
  | { ok: true; attemptId: string; reservedMicros: number }
  | { ok: false; reason: MercurySpendRefusal }

export type GrantRow = {
  grant_hash: string
  profile_key: string
  launch_id: string
  trigger: string
  session_id: string
  admission_id: string | null
  model: string
  price_version: string
  state: string
  provider: MercuryProvider
  billing_kind: MercuryBilling['kind']
  rates_json: string | null
  assignment_id: string | null
  cap_micros: number | null
}

export function hashGrant(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** The local calendar window `period` covers at `now`: days, weeks from Monday, and months. */
export function mercurySpendWindow(
  period: MercurySpendPeriod,
  now: number
): { start: number; end: number } {
  const at = new Date(now)
  const start = new Date(at.getFullYear(), at.getMonth(), at.getDate())
  const end = new Date(start)
  if (period === 'day') {
    end.setDate(start.getDate() + 1)
  } else if (period === 'week') {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
    end.setTime(start.getTime())
    end.setDate(start.getDate() + 7)
  } else {
    start.setDate(1)
    end.setTime(start.getTime())
    end.setMonth(start.getMonth() + 1)
  }
  return { start: start.getTime(), end: end.getTime() }
}

export function limitKey(scope: MercurySpendScope, period: MercurySpendPeriod): string[] {
  return [
    scope.scope,
    scope.scope === 'profile' ? scope.profileKey : '',
    period,
    MERCURY_PRICE_BOOK.currency,
    MERCURY_PRICE_BOOK.provider
  ]
}
