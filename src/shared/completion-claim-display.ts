// When a card says more about a finished turn's claim, the same on desktop and phone.

import type { AgentJournalRenderItem } from './agent-session-journal-types'
import type { CompletionClaim } from './verification-checklist'

/** A claim that nothing speaks against needs no words beside its passes. */
export function claimNeedsShowing({
  warnings,
  reported,
  observed,
  later
}: CompletionClaim): boolean {
  return warnings.length + reported.length + observed.length + later.length > 0
}

/** The newest changes of a chat that never got a checklist, or null. A host that reads checks
 *  publishes nothing for a folder without any. */
export function newestUncheckedChanges(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem | null {
  let newest: AgentJournalRenderItem | null = null
  for (const item of items) {
    if (item.body.kind === 'status' && item.body.checklist) {
      return null
    }
    if (item.body.kind === 'turn-changes' && item.body.files.length > 0) {
      newest = item
    }
  }
  return newest
}

/** How long a host may take to judge a finished turn before its silence means there are no checks. */
export const CHECKLIST_WAIT_MS = 5000
