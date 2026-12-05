import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import { milestoneOfferInput } from '../avatar/avatar-offer-inputs'

export type MilestoneNotificationSender = {
  dispatch(request: NotificationDispatchRequest): unknown
}

/**
 * Turns an orchestrator's `workstream.milestone` into a notification. Each milestone is its own
 * news, so it carries an attention key and never collapses into a neighbour in the burst window.
 */
export function createMilestoneNotifier(deps: {
  sender: () => MilestoneNotificationSender | null
  now(): number
  /** Offers the milestone to this host's avatar hold first; `held` skips the notification. */
  offer?: (input: InboxItemInput) => 'held' | 'direct'
}): (workstream: Workstream, text: string) => void {
  return (workstream, text) => {
    const at = deps.now()
    const id = `workstream-milestone:${workstream.id}:${at}`
    const request: NotificationDispatchRequest = {
      source: 'workstream-milestone',
      title: `${workstream.name}: milestone`,
      body: text,
      worktreeId: workstream.home.workspaceKey,
      worktreeLabel: workstream.name,
      notificationId: id,
      attentionKey: id,
      isActiveWorktree: false
    }
    const offered = deps.offer?.(
      milestoneOfferInput({
        workstreamId: workstream.id,
        worktreeId: workstream.home.workspaceKey,
        text,
        at,
        notice: request
      })
    )
    if (offered === 'held') {
      return
    }
    try {
      void Promise.resolve(deps.sender()?.dispatch(request)).catch((error) => {
        console.warn('[workstreams] milestone notification failed', error)
      })
    } catch (error) {
      console.warn('[workstreams] milestone notification failed', error)
    }
  }
}
