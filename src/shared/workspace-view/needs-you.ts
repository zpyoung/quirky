export type NeedsYouReason = 'waiting' | 'unread' | 'checks-failing'

export type NeedsYouFacts = {
  smartTier?: 'needs-you' | 'done' | 'working'
  hasPermissionRequest: boolean
  hasPendingAsk: boolean
  isUnread: boolean
  /** Absent on rows from a host that predates the field; such a source reads as agent news. */
  unreadSource?: 'agent' | 'user' | 'bell' | null
  /** Undefined means the check status is unknown, which contributes nothing. */
  checksFailing?: boolean
  errored: boolean
}

export type NeedsYouEntry = { reasons: NeedsYouReason[]; errored: boolean }

/**
 * Why a worktree needs the user, in badge order; empty means it does not.
 * A bell-raised unread never counts, so the toggle badge and the list agree.
 */
export function needsYouReasons(facts: NeedsYouFacts): NeedsYouReason[] {
  const reasons: NeedsYouReason[] = []
  if (facts.smartTier === 'needs-you' || facts.hasPermissionRequest || facts.hasPendingAsk) {
    reasons.push('waiting')
  }
  if (facts.isUnread && facts.unreadSource !== 'bell') {
    reasons.push('unread')
  }
  if (facts.checksFailing === true) {
    reasons.push('checks-failing')
  }
  return reasons
}

export function toNeedsYouEntry(facts: NeedsYouFacts): NeedsYouEntry | null {
  const reasons = needsYouReasons(facts)
  return reasons.length > 0 ? { reasons, errored: facts.errored } : null
}
