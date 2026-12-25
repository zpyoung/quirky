import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopCheckpointStore, StoredRestore } from './loop-checkpoint-store'
import type { StoredIteration } from './loop-database'

export type LoopRestoreRecords = Pick<LoopCheckpointStore, 'get' | 'listRestores'>

/** The restore whose files the workspace held since `since`, if any was applied. */
export function lastRestoreSince(
  restores: LoopRestoreRecords | undefined,
  loopId: string,
  since: number
): StoredRestore | null {
  return (
    restores
      ?.listRestores(loopId)
      .findLast(({ state, at }) => state === 'applied' && at >= since) ?? null
  )
}

/** Whether files were put back since `since`, so the workspace is no longer the last iteration's. */
export function wasRestoredSince(
  restores: LoopRestoreRecords | undefined,
  loopId: string,
  since: number
): boolean {
  return lastRestoreSince(restores, loopId, since) !== null
}

/** The iterations whose agent was sent something before attempt `slot`, oldest first. */
export function sentBefore(
  iterations: readonly StoredIteration[],
  slot: LoopAttempt
): StoredIteration[] {
  return iterations.filter(
    ({ n, attempt, promptSent }) =>
      promptSent !== '' && (n < slot.n || (n === slot.n && attempt < slot.attempt))
  )
}

/** The restore whose files attempt `slot` started from, if no other work came between. */
export function restoreBeforeAttempt(
  restores: LoopRestoreRecords | undefined,
  loopId: string,
  iterations: readonly StoredIteration[],
  slot: LoopAttempt
): StoredRestore | null {
  return lastRestoreSince(restores, loopId, sentBefore(iterations, slot).at(-1)?.endedAt ?? 0)
}
