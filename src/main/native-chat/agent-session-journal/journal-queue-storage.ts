import type Database from '../../sqlite/sync-database'
import { AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION } from '../../../shared/agent-session-journal-types'

// Queue rows belong to a chat, not a provider epoch. Rewind and /clear replace history, not drafts.
const JOURNAL_QUEUE_EPOCH = '@queue-v4'
const queueEpoch = `epoch = '${JOURNAL_QUEUE_EPOCH}'`
export const QUEUE_ROWS_FOR_SESSION = `${queueEpoch} AND session_id = ?`

const queueFields = [
  'message_id',
  'position',
  'body_json',
  'fingerprint',
  'created_at',
  'host_instance',
  'state',
  'hold_reason',
  'returned_reason',
  'returned_rejection',
  'settled_at',
  'settled_by_op',
  'consumed_as',
  'carried_from',
  'queued_epoch',
  'queued_sequence',
  'options_json',
  'queued_agent',
  'batch_group',
  'options_agent'
] as const

type QueueField = (typeof queueFields)[number]

export function queueColumn(field: QueueField): string {
  return `json_extract(row_json, '$.card.${field}')`
}

export function selectQueueRows(): string {
  return `SELECT session_id, ${queueFields.map((field) => `${queueColumn(field)} AS ${field}`).join(', ')} FROM journal_rows`
}

export function updateQueueFields(fields: readonly QueueField[]): string {
  return `UPDATE journal_rows SET row_json = json_set(row_json, ${fields.map((field) => `'$.card.${field}', ?`).join(', ')})`
}

/** A v3 build must not open a writable transcript that owns a v4 queue it would ignore. */
export function fenceJournalQueueEpoch(
  db: Database.Database,
  sessionId: string,
  epoch: string
): void {
  db.prepare(`
    UPDATE journal_rows SET row_json = json_set(row_json, '$.v', ${AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION})
    WHERE session_id = ? AND epoch = ? AND seq = 1
      AND json_extract(row_json, '$.v') < ${AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION}
      AND EXISTS (SELECT 1 FROM journal_rows WHERE session_id = ? AND ${queueEpoch})
  `).run(sessionId, epoch, sessionId)
}

export function createJournalQueueIndexes(db: Database.Database): void {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS journal_queue_card_id
      ON journal_rows (session_id, ${queueColumn('message_id')}) WHERE ${queueEpoch};
    CREATE INDEX IF NOT EXISTS journal_queue_consumed_as
      ON journal_rows (session_id, ${queueColumn('consumed_as')}) WHERE ${queueEpoch};
  `)
}

const queueRecord = (sequence: string, timestamp: string, fields: string): string =>
  `json_object('kind', 'queue', 'v', ${AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION},
    'epoch', '${JOURNAL_QUEUE_EPOCH}', 'seq', ${sequence}, 'ts', ${timestamp}, 'fence', 0,
    'card', json_object(${fields}))`

export function insertJournalQueueRow(
  db: Database.Database,
  input: {
    sessionId: string
    sequence: number
    timestamp: number
    card: Record<QueueField, string | number | null>
  }
): void {
  const placeholders = queueFields.map((field) => `'${field}', ?`).join(', ')
  db.prepare(`INSERT INTO journal_rows (session_id, epoch, seq, ts, row_json)
    VALUES (?, '${JOURNAL_QUEUE_EPOCH}', ?, ?, ${queueRecord('?', '?', placeholders)})
  `).run(
    input.sessionId,
    input.sequence,
    input.timestamp,
    input.sequence,
    input.timestamp,
    ...queueFields.map((field) => input.card[field])
  )
}

/** Adopt all old records, including holds and replay receipts, before removing the legacy copy. */
export function migrateLegacyJournalQueue(db: Database.Database): void {
  const legacyFields = queueFields.filter(
    (field) => field !== 'queued_agent' && field !== 'batch_group' && field !== 'options_agent'
  )
  const fields = legacyFields.map((field) => `'${field}', ${field}`).join(', ')
  db.exec(`
    INSERT INTO journal_rows (session_id, epoch, seq, ts, row_json)
    SELECT session_id, '${JOURNAL_QUEUE_EPOCH}', seq, created_at,
      ${queueRecord('seq', 'created_at', fields)}
    FROM (
      SELECT session_id, ${legacyFields.join(', ')},
        row_number() OVER (PARTITION BY session_id ORDER BY position, message_id) AS seq
      FROM queued_messages
    );
    UPDATE journal_rows SET row_json = json_set(row_json, '$.v', ${AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION})
    WHERE seq = 1 AND (session_id, epoch) IN (
      SELECT session_id, epoch FROM journal_sessions
      WHERE session_id IN (SELECT session_id FROM queued_messages)
    ) AND json_extract(row_json, '$.v') < ${AGENT_SESSION_JOURNAL_QUEUE_SCHEMA_VERSION};
    DROP TABLE queued_messages;
  `)
}
