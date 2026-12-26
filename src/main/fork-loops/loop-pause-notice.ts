import type { LoopDecisionRecord } from '../../shared/fork-loops/adaptive-decision-record'
import { pauseDetailText } from '../../shared/fork-loops/pause-detail-text'
import { pauseReasonSentence } from '../../shared/fork-loops/pause-reason-text'
import {
  ADAPTIVE_PAUSE_DETAIL_TEXT,
  adaptivePauseDetailCode
} from '../../shared/fork-loops/adaptive-loop-text'
import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import { loopReasonText, personNeededIn } from '../../shared/fork-loops/loop-reason-text'
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import type { StoredLoop } from './loop-database'
import type { LoopNotifyEvent } from './loop-notify'

/** What to tell the user about a pause; null for one they caused or already know about. */
export function pauseNotice(
  loop: StoredLoop,
  reason: PauseReason,
  decision?: Pick<LoopDecisionRecord, 'at' | 'explanation'>
): { event: LoopNotifyEvent; detail: string } | null {
  const code = adaptivePauseDetailCode(loop)
  const explained = code && ADAPTIVE_PAUSE_DETAIL_TEXT[code]
  const { adaptive } = loop.config
  // a Standard loop's notifications name the reason as they always have
  const named = adaptive ? pauseReasonSentence(reason) : reason
  if (reason.startsWith('cap-')) {
    return { event: 'cap-reached', detail: explained ?? named }
  }
  if (reason === 'user' || reason === 'interrupted-by-restart') {
    return null
  }
  const shown = pauseDetailText({
    ...loop,
    objective: loop.objective && { ...loop.objective, ...(decision ? { decision } : {}) }
  })
  // read whole, because a code that was cut short would say something else
  const whole = redactLoopAttemptText(loop.pauseDetail, Number.POSITIVE_INFINITY)
  const needed = adaptive ? personNeededIn(whole, loopReasonText) : null
  return {
    event: 'paused',
    detail: explained ?? needed ?? (shown ? `${named}: ${shown}` : named)
  }
}
