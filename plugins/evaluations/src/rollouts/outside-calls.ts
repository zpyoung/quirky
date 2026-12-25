import type { z } from 'zod'
import { CALL_WINDOW_MS, isDue, LONGEST_WAIT_MS } from '../experiments/experiment-run'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'

const FIRST_RETRY_MS = 10_000

export type Clock = { now(): number }

/** Null for a lost answer and for one we can't read: neither says what happened. */
export async function answerOrNull<T>(
  schema: z.ZodType<T>,
  call: () => Promise<unknown>
): Promise<T | null> {
  try {
    const answer = schema.safeParse(await call())
    return answer.success ? answer.data : null
  } catch {
    return null
  }
}

export function retryAfter(failures: number): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1))
}

/** Holds the open row of this kind for the time of one call, so that two steps can't both send it. */
export function claimSend(
  records: EvaluationRecords,
  key: StateKey,
  kind: string,
  now: number
): { request: unknown; failures: number } | null {
  return records.transaction(() => {
    const row = records.sends(key).find((send) => send.kind === kind && send.status === 'unknown')
    if (!row || !isDue(row, now)) {
      return null
    }
    const failures = row.failures + 1
    records.moveSend(key.projectKey, row.operationId, 'unknown', {
      status: 'unknown',
      dueAt: now + CALL_WINDOW_MS,
      failures
    })
    return { request: row.request, failures }
  })
}
