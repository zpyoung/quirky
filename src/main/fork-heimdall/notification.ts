import * as electron from 'electron'
import type { WatcherDetail } from '../../shared/fork-heimdall/fleet-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isHeldByAvatar, offerToAvatar } from '../avatar/avatar-offer'
import { heimdallApprovalOfferInput, watcherHoldKey } from '../avatar/avatar-offer-inputs'
import { deliverNativeNotification } from '../ipc/native-notification-delivery'
import type { Store } from '../persistence'

export type WatcherNotificationPublication = 'seed' | 'live' | 'replay'

export type WatcherNotificationTransition = {
  enrollment: WatcherEnrollment
  title: string
  body: string
  notificationId: string
  /** The item the watcher's own host offers to its avatar hold, which the desktop's inbox mirrors. */
  holdKey: string
}

export function deriveWatcherNotificationTransitions(
  previous: WatcherDetail | null,
  next: WatcherDetail,
  publication: WatcherNotificationPublication
): WatcherNotificationTransition[] {
  if (
    publication !== 'live' ||
    !previous ||
    previous.watcher.contact !== 'live' ||
    next.watcher.contact !== 'live' ||
    previous.watcher.target.watcherId !== next.watcher.target.watcherId ||
    previous.watcher.target.connectionId !== next.watcher.target.connectionId ||
    previous.watcher.target.pairingRevision !== next.watcher.target.pairingRevision
  ) {
    return []
  }

  const enrollment = next.watcher.entry.enrollment
  const seenEventIds = new Set(previous.ledger.entries.map((entry) => entry.eventId))
  const transitions: WatcherNotificationTransition[] = []
  for (const entry of next.ledger.entries) {
    if (
      !seenEventIds.has(entry.eventId) &&
      entry.kind === 'escalation' &&
      entry.escalationKind === 'awaiting-approval' &&
      entry.status === 'open' &&
      entry.foldCount === 1 &&
      entry.approvalScope
    ) {
      transitions.push({
        enrollment,
        title: 'Watcher approval requested',
        body: `${entry.approvalScope.actionKind} is waiting for approval`,
        notificationId: `approval:${entry.eventId}`,
        holdKey: watcherHoldKey({ watcherId: enrollment.watcherId, entryId: entry.escalationId })
      })
    }
  }

  if (
    previous.watcher.entry.status.state !== 'terminal' &&
    next.watcher.entry.status.state === 'terminal'
  ) {
    const terminal = next.ledger.entries
      .toReversed()
      .find((entry) => entry.kind === 'terminal' && !seenEventIds.has(entry.eventId))
    const terminalEventId =
      terminal?.eventId ??
      `${enrollment.watcherId}:${enrollment.terminalAtMs ?? next.watcher.observedAtMs}`
    transitions.push({
      enrollment,
      title: 'Watcher reached a terminal state',
      body:
        terminal?.kind === 'terminal'
          ? `${terminal.state}: ${terminal.reason}`
          : (next.watcher.entry.status.reason ?? 'The watcher reached its terminal state.'),
      notificationId: `terminal:${terminalEventId}`,
      holdKey: watcherHoldKey({ watcherId: enrollment.watcherId, entryId: terminalEventId })
    })
  }
  return transitions
}

export function notifyWatcherDetailTransition(
  store: Pick<Store, 'getSettings'>,
  previous: WatcherDetail | null,
  next: WatcherDetail,
  publication: WatcherNotificationPublication
): void {
  for (const transition of deriveWatcherNotificationTransitions(previous, next, publication)) {
    if (isHeldByAvatar(transition.holdKey)) {
      continue
    }
    notifyWatcher(
      store,
      transition.enrollment,
      transition.title,
      transition.body,
      transition.notificationId
    )
  }
}

function watcherNotificationRequest(
  enrollment: WatcherEnrollment,
  notificationId: string
): NotificationDispatchRequest {
  return {
    source: 'agent-task-complete',
    notificationId: `heimdall:${notificationId}`,
    ...(enrollment.worktreeId ? { worktreeId: enrollment.worktreeId } : {}),
    worktreeLabel: enrollment.workspacePath,
    repoLabel: enrollment.repoId,
    isActiveWorktree: false
  }
}

/** Offers a watcher's approval request to this host's avatar hold, and notifies only when it comes back direct. */
export function notifyWatcherApproval(
  store: Pick<Store, 'getSettings'>,
  enrollment: WatcherEnrollment,
  actionKind: string,
  escalationId: string
): void {
  const title = 'Watcher approval requested'
  const body = `${actionKind} is waiting for approval`
  const notificationId = `approval:${enrollment.watcherId}:${actionKind}`
  const offered = offerToAvatar(
    heimdallApprovalOfferInput(
      {
        watcherId: enrollment.watcherId,
        entryId: escalationId,
        repoId: enrollment.repoId,
        worktreeId: enrollment.worktreeId
      },
      { title, body },
      watcherNotificationRequest(enrollment, notificationId)
    )
  )
  if (offered === 'direct') {
    notifyWatcher(store, enrollment, title, body, notificationId)
  }
}

/** Phase 1 emits only rare approval and terminal notifications. */
export function notifyWatcher(
  store: Pick<Store, 'getSettings'>,
  enrollment: WatcherEnrollment,
  title: string,
  body: string,
  notificationId: string
): void {
  if (!('Notification' in electron) || typeof electron.Notification?.isSupported !== 'function') {
    return
  }
  const settings = store.getSettings().notifications
  if (!settings.enabled || !electron.Notification.isSupported()) {
    return
  }
  const args = watcherNotificationRequest(enrollment, notificationId)
  try {
    void Promise.resolve(deliverNativeNotification(args, { title, body }, settings)).catch(
      (error) => {
        console.warn('[heimdall] notification failed:', error)
      }
    )
  } catch (error) {
    console.warn('[heimdall] notification failed:', error)
  }
}
