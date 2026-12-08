import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import { milestoneOfferInput } from '../avatar/avatar-offer-inputs'

/**
 * Turns an orchestrator's `workstream.milestone` into a Needs you update. A milestone is news
 * worth a look, never an alert: it is recorded on this host's ledger and nothing is notified.
 */
export function createMilestoneRecorder(deps: {
  now(): number
  offer: (input: InboxItemInput) => 'held' | 'direct'
}): (workstream: Workstream, text: string) => void {
  return (workstream, text) => {
    deps.offer(
      milestoneOfferInput({
        workstreamId: workstream.id,
        worktreeId: workstream.home.workspaceKey,
        text,
        at: deps.now()
      })
    )
  }
}
