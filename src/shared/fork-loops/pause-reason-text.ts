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

/** What the loop panel calls each reason, for the host to send with a loop's recovery state. */
export const PAUSE_LABEL_TEXT: Record<PauseReason, string> = {
  user: 'Paused by you',
  'cap-iterations': 'Iteration cap reached',
  'cap-time': 'Time cap reached',
  'cap-cost': 'Cost cap reached',
  'no-progress': 'No progress in recent iterations',
  'protected-path': 'Touched a protected path',
  'agent-blocked': 'The agent is blocked',
  'agent-decide': 'The agent needs a decision',
  crashed: 'The agent kept crashing',
  'usage-limit': 'Agent usage limit reached',
  'interrupted-by-restart': 'Interrupted by an app restart',
  unverifiable: 'Lost contact with the agent host',
  'ask-before-next': 'Waiting for your go-ahead',
  'queue-exhausted': 'The queue is empty',
  'measurement-unavailable': 'The goal could not be measured',
  'checkpoint-recovery': 'An earlier result was better',
  handoff: 'A new session could not take over'
}
