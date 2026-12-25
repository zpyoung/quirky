import * as electron from 'electron'
import type { WatcherDetail } from '../../shared/fork-heimdall/fleet-types'
import type { KernelAction, TerminalEntry } from '../../shared/fork-heimdall/ledger-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { ObjectiveActionSchema } from '../../shared/fork-heimdall-objective/objective-actions'
import { OBJECTIVE_BAR_REACHED_PREDICATE_ID } from '../../shared/fork-heimdall-objective/stop-policy'
import {
  HOSTED_REVIEW_LIFECYCLE_CLOSED_PREDICATE_ID,
  hostedReviewTerminalReason
} from '../../shared/fork-hosted-review-sitter/stop-policy'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isHeldByAvatar, offerToAvatar } from '../avatar/avatar-offer'
import {
  heimdallApprovalOfferInput,
  heimdallTerminalOfferInput,
  watcherHoldKey
} from '../avatar/avatar-offer-inputs'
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

const TERMINAL_TITLE = 'Watcher reached a terminal state'

function terminalBody(entry: Pick<TerminalEntry, 'state' | 'reason'>): string {
  return `${entry.state}: ${entry.reason}`
}

const TERMINAL_NOTIFICATION_PREFIX = 'terminal:'

function terminalNotificationId(eventId: string): string {
  return `${TERMINAL_NOTIFICATION_PREFIX}${eventId}`
}

/** A watcher that met its goal finished; one that ended any other way failed. */
export function watcherTerminalOutcome(
  entry: Pick<TerminalEntry, 'state' | 'reason'>
): 'finished' | 'failed' {
  if (entry.state === OBJECTIVE_BAR_REACHED_PREDICATE_ID) {
    return 'finished'
  }
  if (
    entry.state === HOSTED_REVIEW_LIFECYCLE_CLOSED_PREDICATE_ID &&
    entry.reason === hostedReviewTerminalReason('merged')
  ) {
    return 'finished'
  }
  return 'failed'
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
      title: TERMINAL_TITLE,
      body:
        terminal?.kind === 'terminal'
          ? terminalBody(terminal)
          : (next.watcher.entry.status.reason ?? 'The watcher reached its terminal state.'),
      notificationId: terminalNotificationId(terminalEventId),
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
    // a watcher reaching its end is an update, which is listed and never notified
    if (
      transition.notificationId.startsWith(TERMINAL_NOTIFICATION_PREFIX) ||
      isHeldByAvatar(transition.holdKey)
    ) {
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

/** What an approval accepts, because Needs you and the phone approve from the item alone. */
function approvalContext(action: KernelAction): string | undefined {
  const { data } = ObjectiveActionSchema.safeParse(action)
  switch (data?.kind) {
    case 'approve-requirements':
      return data.summary
    case 'activate-plan':
    case 'apply-plan-patch':
      return data.uncoveredRequirementIds?.length
        ? `No task is planned for ${data.uncoveredRequirementIds.join(', ')}.`
        : undefined
    default:
      return undefined
  }
}

/** Offers a watcher's approval request to this host's avatar hold, and notifies only when it comes back direct. */
export function notifyWatcherApproval(
  store: Pick<Store, 'getSettings'>,
  enrollment: WatcherEnrollment,
  action: KernelAction,
  escalationId: string
): void {
  const title = 'Watcher approval requested'
  const body = `${action.kind} is waiting for approval`
  const notificationId = `approval:${enrollment.watcherId}:${action.kind}`
  const offered = offerToAvatar(
    heimdallApprovalOfferInput(
      {
        watcherId: enrollment.watcherId,
        entryId: escalationId,
        repoId: enrollment.repoId,
        worktreeId: enrollment.worktreeId
      },
      { title, body, context: approvalContext(action) },
      watcherNotificationRequest(enrollment, notificationId)
    )
  )
  if (offered === 'direct') {
    notifyWatcher(store, enrollment, title, body, notificationId)
  }
}

/** Records a watcher's fresh terminal state on this host as an update; it is never notified. */
export function offerWatcherTerminal(enrollment: WatcherEnrollment, entry: TerminalEntry): void {
  offerToAvatar(
    heimdallTerminalOfferInput(
      {
        watcherId: enrollment.watcherId,
        entryId: entry.eventId,
        repoId: enrollment.repoId,
        worktreeId: enrollment.worktreeId
      },
      watcherTerminalOutcome(entry),
      { title: TERMINAL_TITLE, body: terminalBody(entry) }
    )
  )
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
