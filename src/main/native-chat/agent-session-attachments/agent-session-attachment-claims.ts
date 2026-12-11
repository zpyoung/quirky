// Which chats hold each stored attachment. A message claims the uploads it references in the same
// host transaction that makes it durable, and the sweep may delete only an upload nobody claims:
// both are synchronous statements on the host's one journal connection, so exactly one wins.

import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/definitive-filesystem-absence'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '../../../shared/agent-session-journal-types'
import { DESKTOP_RPC_CALLER, rpcCallerOperationKey } from '../../runtime/rpc/rpc-caller-identity'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot
} from './agent-session-attachment-references'

const CLAIM_SAVEPOINT = 'agent_session_attachment_claims'
export const LOCAL_ATTACHMENT_OWNER = rpcCallerOperationKey(DESKTOP_RPC_CALLER)

/**
 * Created at every writable open with no `user_version` bump, like the draft table
 * (`ensureQueuedMessagesTable`): an older build ignores them and stays writable.
 * Claims are keyed by upload and chat, so a /clear carry adds the replacement as a second holder
 * and a chat's deletion frees an upload only when its last holder goes.
 */
export function ensureAgentSessionAttachmentClaimTables(db: Database.Database): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS agent_session_attachment_claims (
  upload_id  TEXT    NOT NULL,
  session_id TEXT    NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, session_id)
);
CREATE TABLE IF NOT EXISTS agent_session_attachment_sweeps (
  upload_id  TEXT    NOT NULL PRIMARY KEY,
  started_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_session_attachment_upload_owners (
  upload_id TEXT NOT NULL PRIMARY KEY,
  session_id TEXT,
  caller_key TEXT NOT NULL
);
`)
}

export function recordAgentSessionAttachmentUploadOwner(
  db: Database.Database,
  uploadId: string,
  sessionId: string | null,
  callerKey: string
): void {
  db.prepare(
    'INSERT INTO agent_session_attachment_upload_owners (upload_id, session_id, caller_key) VALUES (?, ?, ?)'
  ).run(uploadId, sessionId, callerKey)
}

export function* readAgentSessionAttachmentAvailableSessions(
  db: Database.Database,
  uploadId: string,
  callerKey: string,
  sessionId?: string
): IterableIterator<string> {
  const sql = `SELECT session_id FROM agent_session_attachment_claims WHERE upload_id = ?
    UNION ALL SELECT session_id FROM agent_session_attachment_upload_owners WHERE upload_id = ? AND caller_key = ?`
  const rows = sessionId
    ? db
        .prepare(`SELECT session_id FROM (${sql}) WHERE session_id = ?`)
        .iterate(uploadId, uploadId, callerKey, sessionId)
    : db.prepare(sql).iterate(uploadId, uploadId, callerKey)
  for (const row of rows) {
    if (typeof row.session_id === 'string') {
      yield row.session_id
    }
  }
}

export class AgentSessionAttachmentExpiredError extends Error {
  constructor() {
    super('A referenced chat attachment is no longer stored on this host.')
    this.name = 'AgentSessionAttachmentExpiredError'
  }
}

export function isAgentSessionAttachmentExpiredError(
  error: unknown
): error is AgentSessionAttachmentExpiredError {
  return error instanceof AgentSessionAttachmentExpiredError
}

function uploadIsStored(root: string, uploadId: string): boolean {
  try {
    return readdirSync(join(root, uploadId)).some(
      (entry) => entry !== AGENT_SESSION_ATTACHMENT_PART_FILE
    )
  } catch {
    return false
  }
}

function isBeingSwept(db: Database.Database, uploadId: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM agent_session_attachment_sweeps WHERE upload_id = ?')
      .get(uploadId) !== undefined
  )
}

function insertClaims(
  db: Database.Database,
  uploadIds: Iterable<string>,
  sessionId: string,
  now: number
): void {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO agent_session_attachment_claims (upload_id, session_id, claimed_at) VALUES (?, ?, ?)'
  )
  for (const uploadId of uploadIds) {
    insert.run(uploadId, sessionId, now)
  }
}

export type AgentSessionAttachmentClaim = {
  stateDirectory: string
  sessionId: string
  body: AgentJournalMessageItem
  /** Authenticated caller for a new attachment reference. */
  publisherKey?: string
  /** A client write fails if it cannot publish a referenced upload. */
  required: boolean
  /** The body this one replaces: uploads it already named are claimed best effort, never required. */
  previous?: AgentJournalMessageItem
  now: number
}

/**
 * Runs inside the transaction that writes the message. Required: throws
 * `AgentSessionAttachmentExpiredError`, rolling the write back, when a reference names an upload
 * this host does not hold or is deleting. Best effort: claims what it can and reports, never
 * failing the write it rides on.
 */
export function claimAgentSessionAttachmentsInTransaction(
  db: Database.Database,
  claim: AgentSessionAttachmentClaim
): void {
  const root = agentSessionAttachmentStoreRoot(claim.stateDirectory)
  const uploadIds = agentSessionAttachmentReferences(root, claim.body)
  if (uploadIds.size === 0) {
    return
  }
  const kept = claim.previous
    ? agentSessionAttachmentReferences(root, claim.previous)
    : new Set<string>()
  const inChat = db.prepare(
    'SELECT 1 FROM agent_session_attachment_claims WHERE upload_id = ? AND session_id = ?'
  )
  const shared = db.prepare('SELECT 1 FROM agent_session_attachment_claims WHERE upload_id = ?')
  const ownerOf = db.prepare(
    'SELECT caller_key, session_id FROM agent_session_attachment_upload_owners WHERE upload_id = ?'
  )
  const mayPublish = (uploadId: string, carry: boolean): boolean => {
    if (inChat.get(uploadId, claim.sessionId) || (carry && shared.get(uploadId))) {
      return true
    }
    const owner = ownerOf.get(uploadId)
    return owner
      ? owner.caller_key === claim.publisherKey &&
          (owner.session_id === null || owner.session_id === claim.sessionId)
      : claim.publisherKey === LOCAL_ATTACHMENT_OWNER
  }
  const required: string[] = []
  const bestEffort: string[] = []
  for (const id of uploadIds) {
    if (claim.required && !kept.has(id)) {
      if (isBeingSwept(db, id) || !uploadIsStored(root, id) || !mayPublish(id, false)) {
        throw new AgentSessionAttachmentExpiredError()
      }
      required.push(id)
    } else if (mayPublish(id, true)) {
      bestEffort.push(id)
    }
  }
  insertClaims(db, required, claim.sessionId, claim.now)
  if (bestEffort.length === 0) {
    return
  }
  db.exec(`SAVEPOINT ${CLAIM_SAVEPOINT}`)
  try {
    insertClaims(db, bestEffort, claim.sessionId, claim.now)
    db.exec(`RELEASE ${CLAIM_SAVEPOINT}`)
  } catch (error) {
    db.exec(`ROLLBACK TO ${CLAIM_SAVEPOINT}`)
    db.exec(`RELEASE ${CLAIM_SAVEPOINT}`)
    console.warn('[agent-session-attachments] claim skipped:', {
      sessionId: claim.sessionId,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

/** The sweep's side of the race: marks an upload as being deleted only while nobody claims it.
 *  True means this sweep won and may delete it; every later claim refuses it. */
export function markUnclaimedUploadForSweep(
  db: Database.Database,
  uploadId: string,
  now: number
): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO agent_session_attachment_sweeps (upload_id, started_at)
       SELECT ?, ? WHERE NOT EXISTS
         (SELECT 1 FROM agent_session_attachment_claims WHERE upload_id = ?)`
    )
    .run(uploadId, now, uploadId)
  return Number(result.changes) > 0
}

export function listUploadsBeingSwept(db: Database.Database): string[] {
  return db
    .prepare('SELECT upload_id FROM agent_session_attachment_sweeps')
    .all()
    .flatMap((row) =>
      typeof row === 'object' &&
      row !== null &&
      'upload_id' in row &&
      typeof row.upload_id === 'string'
        ? [row.upload_id]
        : []
    )
}

export function finishUploadSweep(db: Database.Database, uploadId: string): void {
  db.prepare('DELETE FROM agent_session_attachment_sweeps WHERE upload_id = ?').run(uploadId)
  db.prepare('DELETE FROM agent_session_attachment_upload_owners WHERE upload_id = ?').run(uploadId)
}

/**
 * Claims nothing can use any more: their chat has no record, or their upload is gone from disk
 * (removed outside Quirky). Re-derived on every sweep, so a claim cannot outlive what it protects.
 * Synchronous with the facts it reads, so a claim written meanwhile is judged on today's facts.
 */
export function pruneAgentSessionAttachmentClaims(
  db: Database.Database,
  facts: { root: string; recordedSessionIds: Pick<ReadonlySet<string>, 'has'> | null }
): number {
  const rows = db
    .prepare(`SELECT upload_id, session_id, 0 AS is_owner FROM agent_session_attachment_claims
      UNION ALL SELECT upload_id, session_id, 1 AS is_owner FROM agent_session_attachment_upload_owners`)
    .all()
    .flatMap((row) =>
      typeof row === 'object' &&
      row !== null &&
      'upload_id' in row &&
      'session_id' in row &&
      typeof row.upload_id === 'string' &&
      (typeof row.session_id === 'string' || (row.is_owner === 1 && row.session_id === null))
        ? [{ uploadId: row.upload_id, sessionId: row.session_id, isOwner: row.is_owner === 1 }]
        : []
    )
  const remove = db.prepare(
    'DELETE FROM agent_session_attachment_claims WHERE upload_id = ? AND session_id = ?'
  )
  const removeOwner = db.prepare(
    'DELETE FROM agent_session_attachment_upload_owners WHERE upload_id = ?'
  )
  let removed = 0
  for (const { uploadId, sessionId, isOwner } of rows) {
    const chatGone =
      typeof sessionId === 'string' &&
      facts.recordedSessionIds !== null &&
      !facts.recordedSessionIds.has(sessionId)
    let uploadGone = chatGone
    try {
      if (!chatGone) {
        lstatSync(join(facts.root, uploadId))
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      uploadGone = true
    }
    if (uploadGone) {
      if (isOwner) {
        removeOwner.run(uploadId)
      } else {
        removed += Number(remove.run(uploadId, sessionId).changes)
      }
    }
  }
  return removed
}
