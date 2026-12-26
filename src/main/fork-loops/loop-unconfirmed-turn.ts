import type { StoredIteration, StoredLoop } from './loop-database'

type LastTurn = Pick<StoredIteration, 'endReason' | 'promptSent'>

/** Whether the last prompt reached the agent, or may have, and nothing says what came of it. */
export function isTurnUnconfirmed(
  { state, pauseReason }: Pick<StoredLoop, 'state' | 'pauseReason'>,
  last: LastTurn | undefined
): boolean {
  if (state !== 'paused' || !last || last.promptSent === '') {
    return false
  }
  switch (pauseReason) {
    case 'unverifiable':
      return last.endReason !== 'settled'
    // `crashed` also covers a failure of this host during a turn
    case 'interrupted-by-restart':
    case 'crashed':
      return last.endReason === 'interrupted' || last.endReason === null
    default:
      return false
  }
}
