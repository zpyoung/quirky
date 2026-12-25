import type { PauseReason } from './loop-types'

const PAUSE_REASON_TEXT: Record<PauseReason, string> = {
  user: 'paused by you',
  'cap-iterations': 'iteration cap reached',
  'cap-time': 'time cap reached',
  'cap-cost': 'cost cap reached',
  'no-progress': 'no progress',
  'protected-path': 'touched a protected path',
  'agent-blocked': 'agent blocked',
  'agent-decide': 'agent needs a decision',
  crashed: 'agent kept crashing',
  'usage-limit': 'usage limit reached',
  'interrupted-by-restart': 'interrupted by restart',
  unverifiable: 'lost contact with host',
  'ask-before-next': 'waiting for your OK',
  'queue-exhausted': 'queue is empty',
  'measurement-unavailable': 'goal could not be measured',
  'checkpoint-recovery': 'earlier result was better',
  handoff: 'handoff needs attention'
}

const PAUSE_REASON_LOOKUP = new Map<string, string>(Object.entries(PAUSE_REASON_TEXT))

/** For the phone, the CLI and notifications. A newer host may send a reason without a text here. */
export function pauseReasonText(reason: string): string {
  return PAUSE_REASON_LOOKUP.get(reason) ?? reason.replaceAll('-', ' ')
}

/** The same as the start of a sentence. */
export function pauseReasonSentence(reason: string): string {
  const text = pauseReasonText(reason)
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}
