import { isSingleCallFloorRequestId } from '../avatar/avatar-floor-hold'
import { isApprovalRequestId } from '../runtime/approvals/approval-gate'
import type { AskRegistry } from './ask-registry'

/**
 * Settles the approvals a previous run left open: the calls they held died with that process, so a
 * yes would run nothing. Call once at startup, before this process can hold a call of its own.
 */
export function settleOrphanedApprovals(
  registry: Pick<AskRegistry, 'listOpen' | 'settleOvertaken'>
): void {
  const orphaned = registry
    .listOpen()
    .filter(
      ({ requestId }) => isApprovalRequestId(requestId) || isSingleCallFloorRequestId(requestId)
    )
    // queued asks first, so settling a pane's head never promotes an ask about to settle too
    .toSorted((a, b) => Number(a.surfaced) - Number(b.surfaced))
  for (const { askId } of orphaned) {
    registry.settleOvertaken(
      askId,
      'Quirky restarted before you answered, so nothing ran. Ask again if you still want it.'
    )
  }
}
