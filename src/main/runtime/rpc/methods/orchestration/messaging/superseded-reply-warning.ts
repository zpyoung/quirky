import type { MessageRow, OrchestrationDb } from '../../../../orchestration/db'
import type { SendRecipientWarning } from './recipient-routing'

export function supersededReplyWarning(
  db: OrchestrationDb,
  original: MessageRow
): SendRecipientWarning | undefined {
  const newer: unknown = db.db
    .prepare(`
    SELECT newer.id FROM messages newer
    WHERE newer.run_id = ? AND newer.to_handle = ? AND newer.from_handle = ?
      AND newer.sequence > ? AND newer.type <> 'heartbeat'
      AND (COALESCE(newer.thread_id, newer.id) = ? OR ? = 1)
      AND NOT EXISTS (
        SELECT 1 FROM messages answer
        WHERE answer.run_id = newer.run_id AND answer.from_handle = newer.to_handle
          AND answer.to_handle = newer.from_handle AND answer.sequence > newer.sequence
          AND answer.thread_id = COALESCE(newer.thread_id, newer.id)
      )
    ORDER BY newer.sequence DESC LIMIT 1
  `)
    .get(
      original.run_id,
      original.to_handle,
      original.from_handle,
      original.sequence,
      original.thread_id ?? original.id,
      original.to_handle.startsWith('dispatch:') ? 1 : 0
    )
  if (!newer || typeof newer !== 'object' || !('id' in newer) || typeof newer.id !== 'string') {
    return undefined
  }
  return {
    code: 'superseded_reply',
    recipient: original.from_handle,
    message: `Message ${newer.id} is newer than the one you answered. Inspect it with orchestration inbox --terminal ${original.to_handle} --full, and send a correction if your reply no longer fits.`
  }
}
