import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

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
}): (workstream: Workstream, text: string) => void {
  return (workstream, text) => {
    const id = `workstream-milestone:${workstream.id}:${deps.now()}`
    try {
      void Promise.resolve(
        deps.sender()?.dispatch({
          source: 'workstream-milestone',
          title: `${workstream.name}: milestone`,
          body: text,
          worktreeId: workstream.home.workspaceKey,
          worktreeLabel: workstream.name,
          notificationId: id,
          attentionKey: id,
          isActiveWorktree: false
        })
      ).catch((error) => {
        console.warn('[workstreams] milestone notification failed', error)
      })
    } catch (error) {
      console.warn('[workstreams] milestone notification failed', error)
    }
  }
}
