import { shownPauseDetail } from '../../shared/fork-loops/adaptive-iteration-detail'
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import type { StoredLoop } from './loop-database'
import type { LoopNotifyEvent } from './loop-notify'

/** What to tell the user about a pause; null for one they caused or already know about. */
export function pauseNotice(
  loop: StoredLoop,
  reason: PauseReason
): { event: LoopNotifyEvent; detail: string } | null {
  if (reason.startsWith('cap-')) {
    return { event: 'cap-reached', detail: reason }
  }
  if (reason === 'user' || reason === 'interrupted-by-restart') {
    return null
  }
  const shown = shownPauseDetail(loop)
  return { event: 'paused', detail: shown ? `${reason}: ${shown}` : reason }
}
