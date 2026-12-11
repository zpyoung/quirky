import type Database from '../../../../sqlite/sync-database'
import { getWorkerAttentionFactsForDispatches } from '../worker-terminal/worker-terminal-attention-query'
import { listWorkerTerminalResources } from '../worker-terminal/worker-terminal-listing'

const WAKE_CANDIDATE_LIMIT = 64

export function readMailboxWakeSnapshot(db: Database.Database, runId: string, now: number) {
  const source = { db }
  const rows = listWorkerTerminalResources.call(source, { runId, limit: WAKE_CANDIDATE_LIMIT + 1 })
  // An optional hint must not hide actions owed to workers outside a bounded page.
  if (rows.length === 0 || rows.length > WAKE_CANDIDATE_LIMIT) {
    return null
  }
  const attentionFacts = getWorkerAttentionFactsForDispatches.call(
    source,
    rows.map(({ dispatchId }) => dispatchId),
    now
  )
  return { rows, attentionFacts }
}

export type MailboxWakeSnapshot = ReturnType<typeof readMailboxWakeSnapshot>
export type MailboxWakeRequest = { runId: string; now: number }
export type MailboxWakeReply = { runId: string; result: MailboxWakeSnapshot }
