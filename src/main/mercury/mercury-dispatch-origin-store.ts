// The durable record of who each message bound for a Mercury chat is from. Rows are written inside
// the spending record's IMMEDIATE transactions, so one message is claimed by one hand-over across
// every process and restart. A row holds origin facts and identities only: whatever it lets run
// still needs a fresh grant from the process that sends it.

import type Database from '../sqlite/sync-database'
import type { MercuryDispatchOrigin } from './mercury-dispatch-origins'

/** The profile a message was marked for, at the store generation it had then. */
export type MercuryOriginProfile = { profileKey: string; storeGeneration: number }

export type MercuryOriginKey = { sessionId: string; messageId: string; payloadSha256: string }

export type MercuryOriginRefusal =
  /** No mark for this message: nothing in main sent it. */
  | 'unmarked'
  /** An earlier hand-over took this message and may have run it. */
  | 'claimed'
  | 'expired'
  /** The profile was reset, or the mark names another profile than the chat's. */
  | 'changed-profile'
  /** The text differs from what was marked: nobody verified who wrote this version. */
  | 'changed-payload'

export type MercuryOriginClaimed =
  | { ok: true; origin: MercuryDispatchOrigin; messageId: string; recovered: boolean }
  | { ok: false; reason: MercuryOriginRefusal }

/** A queued card can wait across nights and restarts; one marked longer ago than this is refused. */
export const MERCURY_ORIGIN_TTL_MS = 7 * 24 * 60 * 60_000

type Write = <T>(operation: (db: Database.Database) => T) => T

function originOf(row: Record<string, unknown>): MercuryDispatchOrigin | null {
  if (row.kind === 'owner') {
    return { kind: 'owner' }
  }
  if (
    row.kind !== 'unattended' ||
    typeof row.actor !== 'string' ||
    typeof row.reason !== 'string'
  ) {
    return null
  }
  return {
    kind: 'unattended',
    actor: row.actor,
    reason: row.reason,
    assignmentId: typeof row.assignment_id === 'string' ? row.assignment_id : null,
    budgetRef: typeof row.budget_ref === 'string' ? row.budget_ref : null,
    attempt: typeof row.assignment_attempt === 'number' ? row.assignment_attempt : null
  }
}

export class MercuryDispatchOriginStore {
  constructor(private readonly deps: { write: Write; holder: string; now: () => number }) {}

  /** Records who sent this version of a message. A message a hand-over already took keeps the
   *  record it went out under, so nothing marked later can make it run again. */
  mark(key: MercuryOriginKey, profile: MercuryOriginProfile, origin: MercuryDispatchOrigin): void {
    this.deps.write((db) => {
      const now = this.deps.now()
      db.prepare('DELETE FROM spend_dispatch_origins WHERE marked_ms < ?').run(
        now - MERCURY_ORIGIN_TTL_MS
      )
      const taken = db
        .prepare(
          'SELECT 1 FROM spend_dispatch_origins WHERE session_id = ? AND message_id = ? ' +
            'AND claimed_as IS NOT NULL'
        )
        .get(key.sessionId, key.messageId)
      if (taken) {
        return
      }
      const unattended = origin.kind === 'unattended' ? origin : null
      db.prepare(
        'INSERT INTO spend_dispatch_origins (session_id, message_id, payload_sha256, profile_key, ' +
          'store_generation, kind, actor, reason, assignment_id, budget_ref, assignment_attempt, ' +
          'marked_by, marked_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT (session_id, message_id, payload_sha256) DO UPDATE SET ' +
          'profile_key = excluded.profile_key, store_generation = excluded.store_generation, ' +
          'kind = excluded.kind, actor = excluded.actor, reason = excluded.reason, ' +
          'assignment_id = excluded.assignment_id, budget_ref = excluded.budget_ref, ' +
          'assignment_attempt = excluded.assignment_attempt, marked_by = excluded.marked_by, marked_ms = excluded.marked_ms'
      ).run(
        key.sessionId,
        key.messageId,
        key.payloadSha256,
        profile.profileKey,
        profile.storeGeneration,
        origin.kind,
        unattended?.actor ?? null,
        unattended?.reason ?? null,
        unattended?.assignmentId ?? null,
        unattended?.budgetRef ?? null,
        unattended?.attempt ?? null,
        this.deps.holder,
        now
      )
    })
  }

  /**
   * Takes the mark of one hand-over, once: the first of `candidates` (the hand-over's own id, then
   * the card it hands over) that has any mark decides. Only a mark for this text on this profile
   * generation counts, and a message an earlier hand-over took is never taken again, so a call
   * that may have run is not replayed. `recovered` says another process made the mark.
   */
  claim(input: {
    sessionId: string
    dispatchId: string
    candidates: readonly string[]
    payloadSha256: string
    profile: MercuryOriginProfile
  }): MercuryOriginClaimed {
    return this.deps.write((db) => {
      const now = this.deps.now()
      for (const messageId of input.candidates) {
        const rows = db
          .prepare('SELECT * FROM spend_dispatch_origins WHERE session_id = ? AND message_id = ?')
          .all(input.sessionId, messageId)
        if (rows.length === 0) {
          continue
        }
        if (rows.some((row) => row.claimed_as !== null)) {
          return { ok: false, reason: 'claimed' }
        }
        const row = rows.find((entry) => entry.payload_sha256 === input.payloadSha256)
        if (!row) {
          return { ok: false, reason: 'changed-payload' }
        }
        if (now - Number(row.marked_ms) > MERCURY_ORIGIN_TTL_MS) {
          return { ok: false, reason: 'expired' }
        }
        if (
          row.profile_key !== input.profile.profileKey ||
          Number(row.store_generation) !== input.profile.storeGeneration
        ) {
          return { ok: false, reason: 'changed-profile' }
        }
        const origin = originOf(row)
        if (!origin) {
          return { ok: false, reason: 'unmarked' }
        }
        db.prepare(
          'UPDATE spend_dispatch_origins SET claimed_as = ?, claimed_by = ?, claimed_ms = ? ' +
            'WHERE session_id = ? AND message_id = ? AND payload_sha256 = ?'
        ).run(
          input.dispatchId,
          this.deps.holder,
          now,
          input.sessionId,
          messageId,
          input.payloadSha256
        )
        return { ok: true, origin, messageId, recovered: row.marked_by !== this.deps.holder }
      }
      return { ok: false, reason: 'unmarked' }
    })
  }

  /** Returns a mark this process took to a hand-over that provably sent nothing. */
  release(sessionId: string, messageId: string, dispatchId: string): void {
    this.deps.write((db) => {
      db.prepare(
        'UPDATE spend_dispatch_origins SET claimed_as = NULL, claimed_by = NULL, claimed_ms = NULL ' +
          'WHERE session_id = ? AND message_id = ? AND claimed_as = ? AND claimed_by = ?'
      ).run(sessionId, messageId, dispatchId, this.deps.holder)
    })
  }
}
