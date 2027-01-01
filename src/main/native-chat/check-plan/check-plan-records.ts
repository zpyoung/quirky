// What a chat's check plan has to remember across restarts, on the chat journal database: where the
// chat started, what was last approved or proposed, every result with the inputs it is about, and
// each claim of finished work with what became of its checks since.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type {
  CompletionClaim,
  CompletionUpdate,
  VerificationChecklist,
  VerificationStatus
} from '../../../shared/verification-checklist'
import type { ApprovedRequirements, CheckSuggestion } from './check-plan-inputs'
import type { RecordedCheck } from './check-verdicts'
import type { WorkspaceCheckInput } from './workspace-check-input'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_check_plans (
  session_id TEXT NOT NULL PRIMARY KEY,
  plan TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_check_results (
  session_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY (session_id, record_id)
);
CREATE TABLE IF NOT EXISTS journal_check_corrections (
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY (session_id, request_id, ordinal)
);
CREATE TABLE IF NOT EXISTS journal_check_claims (
  session_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  claim TEXT NOT NULL,
  PRIMARY KEY (session_id, claim_id)
);
CREATE TABLE IF NOT EXISTS journal_check_claim_updates (
  session_id TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  claim_update TEXT NOT NULL,
  PRIMARY KEY (session_id, claim_id, ordinal)
);
CREATE TABLE IF NOT EXISTS journal_check_spending (
  session_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  spending TEXT NOT NULL,
  PRIMARY KEY (session_id, request_id)
);
CREATE TABLE IF NOT EXISTS journal_check_watches (
  session_id TEXT NOT NULL PRIMARY KEY,
  watch TEXT NOT NULL
);
`
const RESULTS_PER_CHAT = 400
/** A replaced row holds what its claim came to, so only the newest are read again. */
export const CLAIMS_PER_CHAT = 50

type CheckPlanBaseline = {
  /** quirky.yaml as the chat started; null when there was none. */
  policyText: string | null
  workspace: WorkspaceCheckInput
}
type StoredCheckPlan = {
  baseline: CheckPlanBaseline
  /** The last approved requirements a source gave, and when that revision first came. */
  requirements: ApprovedRequirements | null
  requirementsSince: number | null
  suggestions: CheckSuggestion[]
}

export type StoredCheck = { id: string } & RecordedCheck

/** What became of a correction that was allowed. */
export type CorrectionProgress =
  /** The model was sent it. */
  | 'started'
  /** A message came first. */
  | 'overtaken'
  /** The run ended without it, whatever the cause. */
  | 'not-continued'
  /** It started, and then the request reached this limit. */
  | 'time-limit'
  | 'cost-limit'

/** One use of a request's allowance, stored before anything is scheduled and never given back. */
export type StoredCorrection = {
  operationId: string
  /** The chat message that carries it, when it isn't sent under `operationId`. */
  messageId?: string
  requestId: string
  /** What asked for it, such as a run about to end or a late report. */
  source: string
  state: 'claimed' | CorrectionProgress
  /** The checks it is for, and each one's failure with the input it failed on. */
  checks: string[]
  failures: string[]
}

/** What an agent claimed by finishing a turn, and how each check stood then. Never rewritten. */
export type StoredClaim = Pick<CompletionClaim, 'id' | 'reported'> & {
  at: number
  input: VerificationChecklist['input']
  requirements: VerificationChecklist['requirements']
  standings: { item: string; status: VerificationStatus; reason: string | null }[]
}
/** `input` names the contents that were judged then. Absent from one that an older build kept. */
export type StoredClaimUpdate = CompletionUpdate & Partial<Pick<StoredClaim, 'input'>>

/** What a request used of its allowance before the chat that goes on with it now. */
export type SpentAllowance = {
  corrections: number
  workedMs: number
  /** Null when nobody can tell, which leaves nothing to spend. */
  costMicros: number | null
  /** The failures that already had a correction. */
  failures: string[]
}
/** What the request's model calls cost by the end of this turn. */
type NotedCost = { turnId: string; costMicros: number }

/** One check of a watched commit, as CI last reported it: the binding a resume must match. */
export type CiWatchCheck = {
  checkId: string
  /** The provider run the check belongs to; null when CI names none. */
  runId: string | null
  /** The provider's own id for this check in that run; null when CI names none. */
  checkRunId: string | null
  attempt: number
}

/** The authorized CI wait of one chat: which commit's checks may resume it, and no other. Watching
 *  grants nothing else: no run is started, pushed or opened from here. */
export type CiWatch = {
  /** The head SHA the checks ran on. */
  commit: string
  /** The execution host that owns the chat and read the evidence. */
  host: string
  review: { provider: 'github' | 'gitlab'; url: string }
  /** The person's request the result belongs to; a newer one supersedes this watch. */
  requestId: string
  /** Digest of the commit's tree input, so local edits since the submission supersede it too. */
  inputDigest: string
  checks: CiWatchCheck[]
  state: 'following' | 'delivering' | 'delivered' | 'closed'
  /** The correction claimed for a late failure, once one is. */
  operationId: string | null
  /** The exact text that correction sends, kept so a restart resends it under the same operation. */
  message: string | null
  /** Why a delivered or closed watch ended, in host words. */
  reason: string | null
  openedAt: number
}

const ciWatchSchema: z.ZodType<CiWatch> = z.strictObject({
  commit: z.string(),
  host: z.string(),
  review: z.strictObject({ provider: z.enum(['github', 'gitlab']), url: z.string() }),
  requestId: z.string(),
  inputDigest: z.string(),
  checks: z.array(
    z.strictObject({
      checkId: z.string(),
      runId: z.string().nullable(),
      checkRunId: z.string().nullable(),
      attempt: z.number()
    })
  ),
  state: z.enum(['following', 'delivering', 'delivered', 'closed']),
  operationId: z.string().nullable(),
  message: z.string().nullable(),
  reason: z.string().nullable(),
  openedAt: z.number()
})
/** Names no message: the row of what a chat was started with. */
const CARRIED_IN = ''

const count = z.number().nonnegative()
export const spentAllowanceSchema: z.ZodType<SpentAllowance> = z.object({
  corrections: count,
  workedMs: count,
  costMicros: count.nullable(),
  failures: z.array(z.string())
})
const notedCostSchema: z.ZodType<NotedCost> = z.object({ turnId: z.string(), costMicros: count })
/** Of a row that can't be read, which must not read as an unused allowance. */
export const ALL_SPENT: SpentAllowance = {
  corrections: Number.MAX_SAFE_INTEGER,
  workedMs: 0,
  costMicros: null,
  failures: []
}

/** Where a request keeps why it got no correction, below the ordinals of its claims. */
const WITHHELD_ORDINAL = 0

export class CheckPlanRecords {
  private prepared: Database.Database | null = null

  constructor(private readonly database: () => JournalHostDatabase) {}

  private db(): Database.Database | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return db
  }

  plan(sessionId: string): StoredCheckPlan | null {
    const row = this.db()
      ?.prepare('SELECT plan FROM journal_check_plans WHERE session_id=?')
      .get(sessionId)
    return row ? JSON.parse(String(row.plan)) : null
  }

  savePlan(sessionId: string, plan: StoredCheckPlan): void {
    this.db()
      ?.prepare(
        'INSERT INTO journal_check_plans (session_id, plan) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET plan=excluded.plan'
      )
      .run(sessionId, JSON.stringify(plan))
  }

  /** The chat's authorized CI watch, as last saved; null when it has none or it can't be read. */
  ciWatch(sessionId: string): CiWatch | null {
    const row = this.db()
      ?.prepare('SELECT watch FROM journal_check_watches WHERE session_id=?')
      .get(sessionId)
    if (!row) {
      return null
    }
    const read = ciWatchSchema.safeParse(JSON.parse(String(row.watch)))
    return read.success ? read.data : null
  }

  /** Replaces the chat's CI watch. One watch stands at a time; a newer commit or request supersedes it. */
  saveCiWatch(sessionId: string, watch: CiWatch): void {
    this.db()
      ?.prepare(
        'INSERT INTO journal_check_watches (session_id, watch) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET watch=excluded.watch'
      )
      .run(sessionId, JSON.stringify(watch))
  }
  /** Oldest first. */
  results(sessionId: string): StoredCheck[] {
    const rows =
      this.db()
        ?.prepare(
          'SELECT record_id, record FROM journal_check_results WHERE session_id=? ORDER BY rowid'
        )
        .all(sessionId) ?? []
    return rows.map((row) => ({ id: String(row.record_id), ...JSON.parse(String(row.record)) }))
  }

  /** Replaces the record of the same run, so a run is one attempt from start to end. */
  saveResult(sessionId: string, id: string, record: Omit<RecordedCheck, 'since'>): void {
    const db = this.db()
    const { status, observedAt } = record.result
    const known = this.results(sessionId).find((each) => each.id === id)
    const since =
      known?.result.status === status ? (known.since ?? known.result.observedAt) : observedAt
    db?.prepare(
      'INSERT INTO journal_check_results (session_id, record_id, record) VALUES (?, ?, ?) ON CONFLICT (session_id, record_id) DO UPDATE SET record=excluded.record'
    ).run(sessionId, id, JSON.stringify({ ...record, since }))
    db?.prepare(
      'DELETE FROM journal_check_results WHERE session_id=? AND rowid NOT IN (SELECT rowid FROM journal_check_results WHERE session_id=? ORDER BY rowid DESC LIMIT ?)'
    ).run(sessionId, sessionId, RESULTS_PER_CHAT)
  }

  /** The journal rows that were a run of a listed check. */
  localRunItems(sessionId: string): Set<string> {
    return new Set(
      this.results(sessionId).flatMap(({ id }) =>
        id.startsWith('ci:') ? [] : (id.split('#')[0] ?? [])
      )
    )
  }

  newestClaim(sessionId: string): StoredClaim | null {
    const row = this.db()
      ?.prepare(
        'SELECT claim FROM journal_check_claims WHERE session_id=? ORDER BY rowid DESC LIMIT 1'
      )
      .get(sessionId)
    return row ? JSON.parse(String(row.claim)) : null
  }

  /** Oldest first. The first is missing once `CLAIMS_PER_CHAT` came after it. */
  claimIds(sessionId: string): string[] {
    const rows =
      this.db()
        ?.prepare('SELECT claim_id FROM journal_check_claims WHERE session_id=? ORDER BY rowid')
        .all(sessionId) ?? []
    return rows.map((row) => String(row.claim_id))
  }

  claim(sessionId: string, claimId: string): StoredClaim | null {
    const row = this.db()
      ?.prepare('SELECT claim FROM journal_check_claims WHERE session_id=? AND claim_id=?')
      .get(sessionId, claimId)
    return row ? JSON.parse(String(row.claim)) : null
  }

  /** Keeps the first record of a claim, whatever is known later. Those in `shown` stay however
   *  many came since, because their rows still say what becomes of them. */
  saveClaim(sessionId: string, claim: StoredClaim, shown: readonly string[]): void {
    const db = this.db()
    const isNew = db
      ?.prepare(
        'INSERT INTO journal_check_claims (session_id, claim_id, claim) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
      )
      .run(sessionId, claim.id, JSON.stringify(claim)).changes
    if (!isNew) {
      return
    }
    db?.prepare(
      `DELETE FROM journal_check_claims WHERE session_id=? AND rowid NOT IN
       (SELECT rowid FROM journal_check_claims WHERE session_id=? ORDER BY rowid DESC LIMIT ?)
       AND claim_id NOT IN (SELECT value FROM json_each(?))`
    ).run(sessionId, sessionId, CLAIMS_PER_CHAT, JSON.stringify(shown))
    db?.prepare(
      `DELETE FROM journal_check_claim_updates WHERE session_id=? AND claim_id NOT IN
       (SELECT claim_id FROM journal_check_claims WHERE session_id=?)`
    ).run(sessionId, sessionId)
  }

  /** How the claim's checks changed since, oldest first. */
  claimUpdates(sessionId: string, claimId: string): StoredClaimUpdate[] {
    const rows =
      this.db()
        ?.prepare(
          'SELECT claim_update FROM journal_check_claim_updates WHERE session_id=? AND claim_id=? ORDER BY ordinal'
        )
        .all(sessionId, claimId) ?? []
    return rows.map((row) => JSON.parse(String(row.claim_update)))
  }

  claimUpdateCount(sessionId: string): number {
    const row = this.db()
      ?.prepare('SELECT COUNT(*) AS held FROM journal_check_claim_updates WHERE session_id=?')
      .get(sessionId)
    return Number(row?.held ?? 0)
  }

  addClaimUpdates(sessionId: string, claimId: string, updates: readonly StoredClaimUpdate[]): void {
    if (updates.length === 0) {
      return
    }
    const known = this.claimUpdates(sessionId, claimId).length
    const insert = this.db()?.prepare(
      'INSERT INTO journal_check_claim_updates (session_id, claim_id, ordinal, claim_update) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
    )
    updates.forEach((update, at) =>
      insert?.run(sessionId, claimId, known + at + 1, JSON.stringify(update))
    )
  }

  /** Every correction of the chat, oldest first. */
  corrections(sessionId: string): StoredCorrection[] {
    const rows =
      this.db()
        ?.prepare(
          'SELECT record FROM journal_check_corrections WHERE session_id=? AND ordinal>? ORDER BY rowid'
        )
        .all(sessionId, WITHHELD_ORDINAL) ?? []
    return rows.map((row) => JSON.parse(String(row.record)))
  }

  /** The turns that carry a correction, which no person asked for. */
  correctionIds(sessionId: string): string[] {
    return this.corrections(sessionId).flatMap(({ operationId, messageId }) =>
      messageId === undefined ? [operationId] : [operationId, messageId]
    )
  }

  /** Call it before the message is sent: a turn nobody knows as a correction's gets a new allowance. */
  carryCorrectionIn(sessionId: string, operationId: string, messageId: string): void {
    this.db()
      ?.prepare(
        "UPDATE journal_check_corrections SET record=json_set(record, '$.messageId', ?) WHERE session_id=? AND json_extract(record, '$.operationId')=?"
      )
      .run(messageId, sessionId, operationId)
  }

  /** Uses one of the request's `allowance`; null when none is left or nothing can be stored. The
   *  key settles a race with another process on the same database. */
  claimCorrection(
    sessionId: string,
    correction: Omit<StoredCorrection, 'operationId' | 'state'>,
    allowance: number
  ): StoredCorrection | null {
    const db = this.db()
    const { requestId } = correction
    const ordinal =
      this.corrections(sessionId).filter((each) => each.requestId === requestId).length + 1
    if (!db || ordinal > allowance) {
      return null
    }
    const digest = createHash('sha256').update(JSON.stringify([sessionId, requestId, ordinal]))
    const claimed: StoredCorrection = {
      ...correction,
      operationId: `correction-${digest.digest('hex').slice(0, 32)}`,
      state: 'claimed'
    }
    const { changes } = db
      .prepare(
        'INSERT INTO journal_check_corrections (session_id, request_id, ordinal, record) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
      )
      .run(sessionId, requestId, ordinal, JSON.stringify(claimed))
    return Number(changes) === 1 ? claimed : null
  }

  /** Says what became of a claim. False when it isn't this chat's, or the same or more is known:
   *  only a correction that started can still reach a limit. */
  settleCorrection(sessionId: string, operationId: string, state: CorrectionProgress): boolean {
    const claimed = this.corrections(sessionId).find((each) => each.operationId === operationId)
    const reachedLimit = state === 'time-limit' || state === 'cost-limit'
    if (claimed?.state !== 'claimed' && !(claimed?.state === 'started' && reachedLimit)) {
      return false
    }
    const result = this.db()
      ?.prepare(
        "UPDATE journal_check_corrections SET record=? WHERE session_id=? AND json_extract(record, '$.operationId')=?"
      )
      .run(JSON.stringify({ ...claimed, state }), sessionId, operationId)
    return result !== undefined
  }

  /** Why the request got no correction, as last decided. */
  withheldCorrection(sessionId: string, requestId: string): string | null {
    const row = this.db()
      ?.prepare(
        'SELECT record FROM journal_check_corrections WHERE session_id=? AND request_id=? AND ordinal=?'
      )
      .get(sessionId, requestId, WITHHELD_ORDINAL)
    return row ? JSON.parse(String(row.record)) : null
  }

  withholdCorrection(sessionId: string, requestId: string, reason: string): void {
    this.db()
      ?.prepare(
        'INSERT INTO journal_check_corrections (session_id, request_id, ordinal, record) VALUES (?, ?, ?, ?) ON CONFLICT (session_id, request_id, ordinal) DO UPDATE SET record=excluded.record'
      )
      .run(sessionId, requestId, WITHHELD_ORDINAL, JSON.stringify(reason))
  }

  private spending(sessionId: string, requestId: string): unknown {
    const row = this.db()
      ?.prepare('SELECT spending FROM journal_check_spending WHERE session_id=? AND request_id=?')
      .get(sessionId, requestId)
    return row ? JSON.parse(String(row.spending)) : null
  }

  private saveSpending(
    sessionId: string,
    requestId: string,
    spending: SpentAllowance | NotedCost
  ): void {
    this.db()
      ?.prepare(
        'INSERT INTO journal_check_spending (session_id, request_id, spending) VALUES (?, ?, ?) ON CONFLICT (session_id, request_id) DO UPDATE SET spending=excluded.spending'
      )
      .run(sessionId, requestId, JSON.stringify(spending))
  }

  noteCost(sessionId: string, requestId: string, cost: NotedCost): void {
    this.saveSpending(sessionId, requestId, cost)
  }

  notedCost(sessionId: string, requestId: string): NotedCost | null {
    return notedCostSchema.safeParse(this.spending(sessionId, requestId)).data ?? null
  }

  /** What the chat's first request had used before the chat began; null for one that began anew. */
  carriedIn(sessionId: string): SpentAllowance | null {
    const stored = this.spending(sessionId, CARRIED_IN)
    return stored === null ? null : (spentAllowanceSchema.safeParse(stored).data ?? ALL_SPENT)
  }

  /** Gives `to`, a chat that can't have run yet, where `from` started, its results and what its
   *  request has used. Said twice it does the same. */
  carry(from: string, to: string, spent: SpentAllowance): void {
    const database = this.database()
    if (!this.db()) {
      throw new Error('the chat journal database takes no writes')
    }
    database.transaction((db) => {
      this.forget(to)
      db.prepare(
        'INSERT INTO journal_check_plans (session_id, plan) SELECT ?, plan FROM journal_check_plans WHERE session_id=?'
      ).run(to, from)
      db.prepare(
        'INSERT INTO journal_check_results (session_id, record_id, record) SELECT ?, record_id, record FROM journal_check_results WHERE session_id=? ORDER BY rowid'
      ).run(to, from)
      db.prepare(
        'INSERT INTO journal_check_watches (session_id, watch) SELECT ?, watch FROM journal_check_watches WHERE session_id=?'
      ).run(to, from)
      this.saveSpending(to, CARRIED_IN, spent)
    })
  }

  /** Drops a purged chat's rows. Throws when it could not, so the caller can try again. */
  forget(sessionId: string): void {
    const db = this.db()
    db?.prepare('DELETE FROM journal_check_plans WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_results WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_corrections WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_claims WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_claim_updates WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_spending WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_watches WHERE session_id=?').run(sessionId)
  }
}
