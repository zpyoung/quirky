import { LOOPS_DECISIONS_RUNTIME_CAPABILITY } from './capability'
import type { PendingLoopDecision } from './loop-owner-decision'
import { isRaceWaiting } from './loop-race'
import type { LoopSnapshot } from './loop-types'

export type LoopActionId =
  | 'pause'
  | 'resume'
  | 'stop'
  | 'steer'
  | 'edit'
  | 'approve-decision'
  | 'decline-decision'

export type LoopUnavailableReason =
  | 'host-lost'
  | 'host-checking'
  | 'loop-ended'
  | 'not-paused'
  | 'already-paused'
  | 'decision-running'
  | 'decision-required'
  | 'race-waiting'
  | 'host-too-old'
  | NonNullable<PendingLoopDecision['approvalBlocked']>

/** What the CLI prints and the desktop translates. */
export const LOOP_UNAVAILABLE_ACTION_TEXT: Record<LoopUnavailableReason, string> = {
  'host-lost': "Quirky can't reach this host. Actions return when it reconnects.",
  'host-checking': 'Checking what this host supports.',
  'loop-ended': 'This loop has ended.',
  'not-paused': 'The loop is already running.',
  'already-paused': 'The loop is already paused.',
  'decision-running': 'An approved change is being applied.',
  'decision-required': 'Answer the pending decision first.',
  'race-waiting': 'Answer the race first.',
  'host-too-old':
    "This host's Quirky version doesn't support this action. Update Quirky on the host.",
  'snapshot-missing': 'The saved files for this checkpoint are no longer available.',
  'folder-no-recovery': 'This folder workspace has no file history to restore from.',
  'recovery-unsupported': "This host can't make this change for loops."
}

export type LoopActionAvailability =
  | { available: true }
  | { available: false; reason: LoopUnavailableReason }

export type LoopActionContext = {
  loop: Pick<LoopSnapshot, 'state' | 'ownerDecisions' | 'race'>
  /** Null until the host has said what it supports. */
  capabilities: readonly string[] | null
  contact: 'live' | 'lost'
}

function transitionBlock(
  action: LoopActionId,
  { state, ownerDecisions, race }: LoopActionContext['loop']
): LoopUnavailableReason | null {
  const pending = ownerDecisions?.pending !== undefined
  const running = ownerDecisions?.last?.state === 'approved'
  switch (action) {
    case 'pause':
      return state === 'paused' ? 'already-paused' : null
    case 'resume':
      if (state !== 'paused') {
        return 'not-paused'
      }
      if (running || pending) {
        return running ? 'decision-running' : 'decision-required'
      }
      return race && isRaceWaiting(race) ? 'race-waiting' : null
    case 'approve-decision':
    case 'decline-decision':
      return running ? 'decision-running' : null
    case 'stop':
    case 'steer':
    case 'edit':
      return null
  }
}

/**
 * Whether a loop action can be sent, and the one reason when it can't. The ordinary controls need
 * only `loops.v1`, so a host that has not answered yet never turns them off.
 */
export function loopActionAvailability(
  action: LoopActionId,
  { loop, capabilities, contact }: LoopActionContext
): LoopActionAvailability {
  const reason = ((): LoopUnavailableReason | null => {
    if (contact === 'lost') {
      return 'host-lost'
    }
    if (loop.state === 'completed' || loop.state === 'stopped') {
      return 'loop-ended'
    }
    const transition = transitionBlock(action, loop)
    if (transition) {
      return transition
    }
    if (action !== 'approve-decision' && action !== 'decline-decision') {
      return null
    }
    if (capabilities === null) {
      return 'host-checking'
    }
    if (!capabilities.includes(LOOPS_DECISIONS_RUNTIME_CAPABILITY)) {
      return 'host-too-old'
    }
    return action === 'approve-decision'
      ? (loop.ownerDecisions?.pending?.approvalBlocked ?? null)
      : null
  })()
  return reason === null ? { available: true } : { available: false, reason }
}
