// Mercury proposals, durable across restarts. A proposal's content is immutable once written and
// the database refuses any edit to it; only its status moves, by compare-and-set, so two decisions
// arriving together settle exactly one. The audit journal is append-only.

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { MercuryProposalActor, MercuryProposalTarget } from './mercury-tool-contract'

export const MERCURY_PROPOSAL_STATUSES = [
  'pending',
  'approving',
  'applied',
  'rejected',
  'expired',
  'stale',
  'refused',
  'failed'
] as const
export type MercuryProposalStatus = (typeof MERCURY_PROPOSAL_STATUSES)[number]

export type MercuryProposalRecord = {
  id: string
  createdAt: number
  expiresAt: number
  actor: MercuryProposalActor
  /** The chat whose turn proposed it; the hold anchors to that chat. */
  sessionId: string
  operation: string
  target: MercuryProposalTarget
  baseRevision: string
  payload: Record<string, unknown>
  digest: string
  summary: string
  /** The exact lines a reviewer sees, fixed when the proposal is written. */
  display: string[]
  retryOf: string | null
  restoreOf: string | null
  status: MercuryProposalStatus
  outcome: Record<string, unknown> | null
  decidedAt: number | null
}

export type MercuryAppliedVersion = {
  proposalId: string
  appliedRevision: string
  /** The protected snapshot a restore returns to; never shown to a model. */
  rollback: Record<string, unknown>
  appliedAt: number
}

export type MercuryProposalAuditEvent = {
  seq: number
  at: number
  proposalId: string
  event: string
  actor: MercuryProposalActor
  outcome: string
  detail: Record<string, unknown>
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL,
  actor_json TEXT NOT NULL,
  session_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  target_json TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  summary TEXT NOT NULL,
  display_json TEXT NOT NULL,
  retry_of TEXT NULL,
  restore_of TEXT NULL,
  status TEXT NOT NULL,
  outcome_json TEXT NULL,
  decided_ms INTEGER NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS proposals_open_digest ON proposals (digest)
  WHERE status IN ('pending', 'approving');
CREATE INDEX IF NOT EXISTS proposals_status ON proposals (status, expires_ms);
CREATE TRIGGER IF NOT EXISTS proposals_content_immutable
  BEFORE UPDATE OF id, created_ms, expires_ms, actor_json, session_id, operation, target_json,
    base_revision, payload_json, digest, summary, display_json, retry_of, restore_of ON proposals
  BEGIN SELECT RAISE(ABORT, 'a Mercury proposal is immutable'); END;
CREATE TRIGGER IF NOT EXISTS proposals_kept BEFORE DELETE ON proposals
  BEGIN SELECT RAISE(ABORT, 'Mercury proposals are kept'); END;
CREATE TABLE IF NOT EXISTS proposal_versions (
  proposal_id TEXT PRIMARY KEY,
  applied_revision TEXT NOT NULL,
  rollback_json TEXT NOT NULL,
  applied_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS proposal_versions_immutable BEFORE UPDATE ON proposal_versions
  BEGIN SELECT RAISE(ABORT, 'an applied version is immutable'); END;
CREATE TABLE IF NOT EXISTS proposal_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms INTEGER NOT NULL,
  proposal_id TEXT NOT NULL,
  event TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail_json TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS proposal_audit_no_update BEFORE UPDATE ON proposal_audit
  BEGIN SELECT RAISE(ABORT, 'the proposal audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS proposal_audit_no_delete BEFORE DELETE ON proposal_audit
  BEGIN SELECT RAISE(ABORT, 'the proposal audit is append-only'); END;
`

export class MercuryProposalStore {
  private readonly db: Database

  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    }
    this.db = new Database(path, { timeout: 5_000 })
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec(SCHEMA)
  }

  close(): void {
    this.db.close()
  }

  /** Writes a new pending proposal; false when an open one already has this digest. */
  insert(record: MercuryProposalRecord): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO proposals (id, created_ms, expires_ms, actor_json, session_id,
           operation, target_json, base_revision, payload_json, digest, summary, display_json,
           retry_of, restore_of, status, outcome_json, decided_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL)`
      )
      .run(
        record.id,
        record.createdAt,
        record.expiresAt,
        JSON.stringify(record.actor),
        record.sessionId,
        record.operation,
        JSON.stringify(record.target),
        record.baseRevision,
        JSON.stringify(record.payload),
        record.digest,
        record.summary,
        JSON.stringify(record.display),
        record.retryOf,
        record.restoreOf
      )
    return Number(result.changes) === 1
  }

  get(id: string): MercuryProposalRecord | null {
    const row = this.db.prepare('SELECT * FROM proposals WHERE id = ?').get(id)
    return row === undefined ? null : readProposal(row)
  }

  openByDigest(digest: string): MercuryProposalRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM proposals WHERE digest = ? AND status IN ('pending', 'approving')`)
      .get(digest)
    return row === undefined ? null : readProposal(row)
  }

  /** Every proposal in `status`, oldest first. */
  withStatus(status: 'pending' | 'approving'): MercuryProposalRecord[] {
    return this.db
      .prepare('SELECT * FROM proposals WHERE status = ? ORDER BY created_ms, id')
      .all(status)
      .map(readProposal)
  }

  /** Every proposal still waiting for a decision, oldest first. */
  pending(): MercuryProposalRecord[] {
    return this.withStatus('pending')
  }

  /** Moves one proposal from `from` to `to` only if it is still `from` and still has `digest`. */
  transition(
    id: string,
    digest: string,
    from: MercuryProposalStatus,
    to: MercuryProposalStatus,
    at: number,
    outcome: Record<string, unknown> | null = null
  ): boolean {
    const result = this.db
      .prepare(
        `UPDATE proposals SET status = ?, outcome_json = ?, decided_ms = ?
         WHERE id = ? AND digest = ? AND status = ?`
      )
      .run(to, outcome === null ? null : JSON.stringify(outcome), at, id, digest, from)
    return Number(result.changes) === 1
  }

  recordVersion(version: MercuryAppliedVersion): void {
    this.db
      .prepare(
        `INSERT INTO proposal_versions (proposal_id, applied_revision, rollback_json, applied_ms)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        version.proposalId,
        version.appliedRevision,
        JSON.stringify(version.rollback),
        version.appliedAt
      )
  }

  version(proposalId: string): MercuryAppliedVersion | null {
    const row = this.db
      .prepare('SELECT * FROM proposal_versions WHERE proposal_id = ?')
      .get(proposalId)
    if (row === undefined) {
      return null
    }
    return {
      proposalId: text(row.proposal_id),
      appliedRevision: text(row.applied_revision),
      rollback: record(JSON.parse(text(row.rollback_json))),
      appliedAt: Number(row.applied_ms)
    }
  }

  audit(entry: Omit<MercuryProposalAuditEvent, 'seq'>): void {
    this.db
      .prepare(
        `INSERT INTO proposal_audit (at_ms, proposal_id, event, actor_json, outcome, detail_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.at,
        entry.proposalId,
        entry.event,
        JSON.stringify(entry.actor),
        entry.outcome,
        JSON.stringify(entry.detail)
      )
  }

  auditFor(proposalId: string): MercuryProposalAuditEvent[] {
    return this.db
      .prepare('SELECT * FROM proposal_audit WHERE proposal_id = ? ORDER BY seq')
      .all(proposalId)
      .map((row) => ({
        seq: Number(row.seq),
        at: Number(row.at_ms),
        proposalId: text(row.proposal_id),
        event: text(row.event),
        actor: readActor(row.actor_json),
        outcome: text(row.outcome),
        detail: record(JSON.parse(text(row.detail_json)))
      }))
  }
}

function readProposal(row: SqliteRow): MercuryProposalRecord {
  const status = text(row.status)
  return {
    id: text(row.id),
    createdAt: Number(row.created_ms),
    expiresAt: Number(row.expires_ms),
    actor: readActor(row.actor_json),
    sessionId: text(row.session_id),
    operation: text(row.operation),
    target: readTarget(row.target_json),
    baseRevision: text(row.base_revision),
    payload: record(JSON.parse(text(row.payload_json))),
    digest: text(row.digest),
    summary: text(row.summary),
    display: stringList(JSON.parse(text(row.display_json))),
    retryOf: row.retry_of === null ? null : text(row.retry_of),
    restoreOf: row.restore_of === null ? null : text(row.restore_of),
    // a status a newer build wrote reads as failed, so nothing applies it
    status: isStatus(status) ? status : 'failed',
    outcome: row.outcome_json === null ? null : record(JSON.parse(text(row.outcome_json))),
    decidedAt: row.decided_ms === null ? null : Number(row.decided_ms)
  }
}

function isStatus(value: string): value is MercuryProposalStatus {
  return (MERCURY_PROPOSAL_STATUSES as readonly string[]).includes(value)
}

function readActor(value: unknown): MercuryProposalActor {
  const parsed = record(JSON.parse(text(value)))
  return {
    role: parsed.role === 'bot' ? 'bot' : 'avatar',
    profileKey: typeof parsed.profileKey === 'string' ? parsed.profileKey : '',
    botId: typeof parsed.botId === 'string' ? parsed.botId : null
  }
}

function readTarget(value: unknown): MercuryProposalTarget {
  const parsed = record(JSON.parse(text(value)))
  return {
    kind: typeof parsed.kind === 'string' ? parsed.kind : '',
    id: typeof parsed.id === 'string' ? parsed.id : ''
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value)
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === 'string')
    : []
}
