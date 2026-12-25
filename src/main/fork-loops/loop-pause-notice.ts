import { shownPauseDetail } from '../../shared/fork-loops/adaptive-iteration-detail'
import {
  ADAPTIVE_PAUSE_DETAIL_TEXT,
  adaptivePauseDetailCode
} from '../../shared/fork-loops/adaptive-loop-text'
import { personNeededIn, personNeededText } from '../../shared/fork-loops/person-needed-text'
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import type { StoredLoop } from './loop-database'
import type { LoopNotifyEvent } from './loop-notify'

/** What to tell the user about a pause; null for one they caused or already know about. */
export function pauseNotice(
  loop: StoredLoop,
  reason: PauseReason
): { event: LoopNotifyEvent; detail: string } | null {
  const code = adaptivePauseDetailCode(loop)
  const explained = code && ADAPTIVE_PAUSE_DETAIL_TEXT[code]
  if (reason.startsWith('cap-')) {
    return { event: 'cap-reached', detail: explained ?? reason }
  }
  if (reason === 'user' || reason === 'interrupted-by-restart') {
    return null
  }
  const shown = shownPauseDetail(loop)
  const needed = loop.config.adaptive ? personNeededIn(shown, personNeededText) : null
  return {
    event: 'paused',
    detail: explained ?? needed ?? (shown ? `${reason}: ${shown}` : reason)
  }
}
