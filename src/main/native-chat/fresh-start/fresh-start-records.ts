// Each fresh start of a stalled chat, on the chat journal database: what the person approved, the
// new chat it goes to and how far it got. The row is written before anything is stopped or created,
// so an exit in the middle leaves one start to finish and never a second one.

import { z } from 'zod'
import type { HandoffManifest } from '../../../packages/plugin-sdk/handoff'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { createSentFreshStartRecovery } from './fresh-start-delivery'
import { spentAllowanceSchema } from '../check-plan/check-plan-records'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_fresh_starts (
  parent_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  successor_id TEXT NOT NULL UNIQUE,
  message_id TEXT NOT NULL,
  state TEXT NOT NULL,
  told INTEGER NOT NULL DEFAULT 0,
  parent_gone INTEGER NOT NULL DEFAULT 0,
  repeats INTEGER NOT NULL DEFAULT 0,
  approval TEXT NOT NULL,
  sent TEXT,
  PRIMARY KEY (parent_id, request_id)
);
`

const WordsSchema = z.object({
  id: z.string(),
  kind: z.enum(['request', 'steering', 'message']),
  text: z.string(),
  /** How many characters of it were too many to carry. */
  cut: z.number().optional()
})
const FileSchema = z.object({ path: z.string(), digest: z.string() })

const ApprovalSchema = z.object({
  /** What the person said, oldest first, as they approved it. */
  words: z.array(WordsSchema),
  /** Their messages that didn't fit. */
  olderMessages: z.number(),
  /** Files the person named; the handoff waits when one changes. */
  files: z.array(FileSchema),
  /** Files the person named that weren't there when they approved. */
  missing: z.array(z.string()),
  /** Files the earlier attempt changed, as they were then. */
  changed: z.array(FileSchema.extend({ digest: z.string().nullable() })),
  /** What the host saw of the earlier attempts. */
  facts: z.array(z.string()),
  /** Checks an earlier attempt said passed, without one the host has. */
  claimed: z.array(z.string()),
  /** The checks that passed on `input`, and what the host saw of each failure, by check. */
  passed: z.array(z.string()),
  failures: z.record(z.string(), z.object({ recordId: z.string(), text: z.string() })),
  input: z.string().nullable(),
  spent: spentAllowanceSchema,
  /** The chats this request was worked on in, oldest first. */
  attempts: z.array(z.string()),
  /** The sessions of the tasks those chats handed out. */
  specialists: z.array(z.string()).optional()
})
export type FreshStartApproval = z.infer<typeof ApprovalSchema>
export type ApprovedWords = z.infer<typeof WordsSchema>
export type ApprovedFile = z.infer<typeof FileSchema>

const RowSchema = z.object({
  parent_id: z.string(),
  request_id: z.string(),
  operation_id: z.string(),
  successor_id: z.string(),
  message_id: z.string(),
  state: z.enum(['preparing', 'started', 'sent', 'gone']),
  told: z.number(),
  repeats: z.number(),
  approval: z.string().transform((json) => ApprovalSchema.parse(JSON.parse(json)))
})

export type StoredFreshStart = {
  parentId: string
  /** The person's message the start goes on with. */
  requestId: string
  operationId: string
  successorId: string
  /** The new chat's first message. */
  messageId: string
  /** `started`: the new chat exists and its agent hasn't been given the handoff yet.
   *  `gone`: the new chat was deleted. */
  state: 'preparing' | 'started' | 'sent' | 'gone'
  /** Whether the old chat says so. */
  told: boolean
  /** An earlier new chat of this request was deleted, and what was used there isn't known any more. */
  isRepeat: boolean
  approval: FreshStartApproval
}

function storedStart(value: unknown): StoredFreshStart {
  const row = RowSchema.parse(value)
  return {
    parentId: row.parent_id,
    requestId: row.request_id,
    operationId: row.operation_id,
    successorId: row.successor_id,
    messageId: row.message_id,
    state: row.state,
    told: row.told === 1,
    isRepeat: row.repeats === 1 || row.state === 'gone',
    approval: row.approval
  }
}

export class FreshStartRecords {
  private prepared: Database.Database | null = null
  private readonly recovery = createSentFreshStartRecovery()

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly journalOf: (sessionId: string) => AgentSessionJournal | undefined = () =>
      undefined
  ) {}

  private open(): JournalHostDatabase | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return database
  }

  canWrite(): boolean {
    return this.open() !== null
  }

  private one(where: string, ...values: string[]): StoredFreshStart | null {
    const row = this.open()
      ?.db.prepare(`SELECT * FROM journal_fresh_starts WHERE ${where} ORDER BY rowid DESC LIMIT 1`)
      .get(...values)
    return row ? storedStart(row) : null
  }

  ofRequest(parentId: string, requestId: string): StoredFreshStart | null {
    return this.one('parent_id=? AND request_id=?', parentId, requestId)
  }

  ofOperation(parentId: string, operationId: string): StoredFreshStart | null {
    return this.one('parent_id=? AND operation_id=?', parentId, operationId)
  }

  ofSuccessor(successorId: string): StoredFreshStart | null {
    return this.one('successor_id=?', successorId)
  }

  /** The request of this chat that another chat goes on with, or did until it was deleted. */
  replacedRequest(parentId: string): string | null {
    return (
      this.one("parent_id=? AND (state<>'preparing' OR repeats=1)", parentId)?.requestId ?? null
    )
  }

  /** Starts of this chat that nothing says the end of. */
  preparing(parentId: string): StoredFreshStart[] {
    return this.many("parent_id=? AND state='preparing'", parentId)
  }

  /** What this chat doesn't show yet. */
  untold(parentId: string): StoredFreshStart[] {
    return this.many("parent_id=? AND told=0 AND state IN ('started', 'sent')", parentId)
  }

  private many(where: string, ...values: string[]): StoredFreshStart[] {
    const rows = this.open()
      ?.db.prepare(`SELECT * FROM journal_fresh_starts WHERE ${where} ORDER BY rowid`)
      .all(...values)
    return (rows ?? []).map(storedStart)
  }

  /** Stores what is about to happen, in place of any start of the same request. Throws when it
   *  can't, and then nothing may happen. */
  begin(start: Omit<StoredFreshStart, 'state' | 'told' | 'isRepeat'>): void {
    this.write(
      `INSERT OR REPLACE INTO journal_fresh_starts
       (parent_id, request_id, operation_id, successor_id, message_id, state, approval, repeats)
       VALUES (?, ?, ?, ?, ?, 'preparing', ?, COALESCE((SELECT repeats=1 OR state='gone'
         FROM journal_fresh_starts WHERE parent_id=? AND request_id=?), 0))`,
      start.parentId,
      start.requestId,
      start.operationId,
      start.successorId,
      start.messageId,
      JSON.stringify(start.approval),
      start.parentId,
      start.requestId
    )
  }

  approve(successorId: string, approval: FreshStartApproval): void {
    this.write(
      'UPDATE journal_fresh_starts SET approval=? WHERE successor_id=?',
      JSON.stringify(approval),
      successorId
    )
  }

  markStarted(successorId: string): void {
    this.write(
      "UPDATE journal_fresh_starts SET state='started' WHERE successor_id=? AND state='preparing'",
      successorId
    )
  }

  markTold(successorId: string): void {
    this.write('UPDATE journal_fresh_starts SET told=1 WHERE successor_id=?', successorId)
  }

  markSent(successorId: string, manifest: HandoffManifest): void {
    this.recovery.noteSent(successorId)
    this.write(
      "UPDATE journal_fresh_starts SET state='sent', sent=? WHERE successor_id=? AND state='started'",
      JSON.stringify(manifest),
      successorId
    )
  }

  /** The agent turned the message down, so the next one carries the handoff. */
  oweAgain(successorId: string): void {
    this.write(
      "UPDATE journal_fresh_starts SET state='started', sent=NULL WHERE successor_id=? AND state='sent'",
      successorId
    )
  }

  /** Explicit fresh-start action on an existing successor: authorize sent-recovery once. */
  async existingFor(
    parentId: string,
    operationId: string,
    requestId: string,
    previewCurrent: boolean,
    targetClientMessageId: string | undefined,
    openedChat: (
      sessionId: string
    ) => Promise<{ session: { journal: AgentSessionJournal } } | string>,
    hasRecord: (sessionId: string) => unknown
  ): Promise<StoredFreshStart | null> {
    const standing = (start: StoredFreshStart | null) =>
      start && start.state !== 'gone' && hasRecord(start.successorId) ? start : null
    const existing =
      standing(this.ofOperation(parentId, operationId)) ??
      standing(this.ofRequest(parentId, requestId))
    if (existing) {
      await this.authorizeRecovery(
        existing,
        operationId,
        previewCurrent,
        targetClientMessageId,
        openedChat
      )
    }
    return existing
  }

  async authorizeRecovery(
    existing: StoredFreshStart,
    operationId: string,
    previewCurrent: boolean,
    targetClientMessageId: string | undefined,
    openedChat: (
      sessionId: string
    ) => Promise<{ session: { journal: AgentSessionJournal } } | string>
  ): Promise<void> {
    if (
      existing.state !== 'sent' ||
      operationId === existing.operationId ||
      !previewCurrent ||
      !targetClientMessageId ||
      targetClientMessageId === existing.messageId
    ) {
      return
    }
    const opened = await openedChat(existing.successorId)
    const journal = typeof opened === 'string' ? undefined : opened.session.journal
    if (!journal || journal.submission(targetClientMessageId)) {
      return
    }
    this.recovery.authorize(existing.successorId, targetClientMessageId)
  }

  /** True when a 'sent' start stays spent; otherwise re-owes it (see the delivery seam). */
  sentRecovery(
    owed: StoredFreshStart,
    currentClientMessageId: string
  ): 'blocked' | 'recovering' | 'ordinary' {
    if (owed.state !== 'sent') {
      return 'ordinary'
    }
    const journal = this.journalOf(owed.successorId)
    return this.recovery.consume(owed.successorId, journal, owed.messageId, currentClientMessageId)
      ? 'recovering'
      : 'blocked'
  }

  /** Drops a start that never made its chat. */
  drop(successorId: string): void {
    this.write(
      "DELETE FROM journal_fresh_starts WHERE successor_id=? AND state='preparing'",
      successorId
    )
  }

  /** Drops what a purged chat was given. That it was started stays while the old chat is there,
   *  because its request can't have its allowance back. */
  forget(sessionId: string): void {
    this.recovery.forget(sessionId)
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    database.transaction((db) => {
      const given = this.ofSuccessor(sessionId)
      // A create that is taken back purges the chat too, and its start can still be tried again.
      if (given && given.state !== 'preparing') {
        const approval: FreshStartApproval = {
          ...given.approval,
          words: [],
          files: [],
          missing: [],
          changed: [],
          facts: [],
          claimed: [],
          failures: {}
        }
        db.prepare(
          "UPDATE journal_fresh_starts SET state='gone', sent=NULL, approval=? WHERE successor_id=?"
        ).run(JSON.stringify(approval), sessionId)
      }
      db.prepare('UPDATE journal_fresh_starts SET parent_gone=1 WHERE parent_id=?').run(sessionId)
      db.prepare(
        "DELETE FROM journal_fresh_starts WHERE parent_gone=1 AND state IN ('gone', 'preparing')"
      ).run()
    })
  }

  private write(sql: string, ...values: string[]): void {
    const database = this.open()
    if (!database) {
      throw new Error('the chat journal database takes no writes')
    }
    database.db.prepare(sql).run(...values)
  }
}
