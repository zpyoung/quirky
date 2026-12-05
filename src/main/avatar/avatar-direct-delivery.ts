import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../shared/notification-settings-types'
import type {
  AvatarDeliveryReceipt,
  DirectNotice,
  DirectNoticeRequest,
  InboxItem
} from '../../shared/avatar/avatar-types'
import type { AvatarDirectDeliveryReason } from './avatar-hold'
import type { AvatarDeliveryReceipts } from './avatar-hold-persistence'

/** The three ways a held item reaches you without the avatar. Each is resolved at delivery time. */
export type AvatarDirectDeliveryChannels = {
  /** The desktop's delivery service; null before the window wires it or on a host without one. */
  dispatch(
    request: NotificationDispatchRequest
  ): { delivered: boolean } | Promise<{ delivered: boolean }> | null
  /** The native banner Heimdall and loops use; does nothing when notifications are off or unsupported. */
  native(notice: { title: string; body: string; notificationId: string }): void
  /**
   * Sends a liaison decision at once, with `note` added to its notice when one is given; false
   * when no workstream ledger runs on this host.
   */
  sendDecisionNow(workstreamId: string, decisionId: string, note: string | null): Promise<boolean>
}

export type AvatarDirectDelivery = {
  /** Replays the item's persisted notice on its channel, at most once per item. */
  deliverHeldItemDirect(item: InboxItem, reason: AvatarDirectDeliveryReason): Promise<boolean>
}

/** Added to an item's notice when it reaches you at its deadline, on every channel. */
export const AVATAR_LATE_NOTE = "The avatar didn't get to this."

function withLateNote<T extends { body?: string }>(request: T, late: boolean): T {
  if (!late || request.body === undefined) {
    return request
  }
  return {
    ...request,
    body: request.body ? `${request.body}\n${AVATAR_LATE_NOTE}` : AVATAR_LATE_NOTE
  }
}

function isDispatchRequest(request: DirectNoticeRequest): request is NotificationDispatchRequest {
  return 'source' in request
}

function isNativeRequest(
  request: DirectNoticeRequest
): request is { title: string; body: string; notificationId: string } {
  return 'title' in request && 'notificationId' in request && !('source' in request)
}

function isDecisionRequest(
  request: DirectNoticeRequest
): request is { workstreamId: string; decisionId: string } {
  return 'workstreamId' in request && 'decisionId' in request && !('source' in request)
}

/** The id a notice the avatar originates carries, so it can be replaced and dismissed. */
export function avatarItemNotificationId(itemId: string): string {
  return `avatar:item:${itemId}`
}

/** An avatar-sourced notice has no id at the offer site; it takes one from its item here. */
function stampedNotice(item: InboxItem, notice: DirectNotice): DirectNotice {
  const request = notice.request
  if (
    request === null ||
    !isDispatchRequest(request) ||
    request.source !== 'avatar' ||
    request.notificationId
  ) {
    return notice
  }
  return { ...notice, request: { ...request, notificationId: avatarItemNotificationId(item.id) } }
}

function notificationIdOf(notice: DirectNotice): string | null {
  const request = notice.request
  if (request === null) {
    return null
  }
  if (isDecisionRequest(request)) {
    return `wsdec:${request.workstreamId}:${request.decisionId}`
  }
  return request.notificationId ?? null
}

async function sendOnChannel(
  channels: AvatarDirectDeliveryChannels,
  notice: DirectNotice,
  late: boolean
): Promise<boolean> {
  const request = notice.request
  if (request === null) {
    return true
  }
  switch (notice.channel) {
    case 'delivery-service': {
      if (!isDispatchRequest(request)) {
        return true
      }
      const { holdKey: _held, ...unheld } = request
      const result = channels.dispatch(withLateNote(unheld, late))
      if (result === null) {
        return false
      }
      await result
      return true
    }
    case 'native':
      if (!isNativeRequest(request)) {
        return true
      }
      channels.native(withLateNote(request, late))
      return true
    case 'workstream-decision':
      return isDecisionRequest(request)
        ? channels.sendDecisionNow(
            request.workstreamId,
            request.decisionId,
            late ? AVATAR_LATE_NOTE : null
          )
        : true
  }
}

/**
 * Notifies at most once per item: skipped when a receipt exists, and receipted after `notify`
 * reports it went out. A crash between the two notifies again on restart, never zero times.
 */
export async function notifyWithReceipt(
  receipts: AvatarDeliveryReceipts,
  receipt: Omit<AvatarDeliveryReceipt, 'deliveredAt'>,
  notify: () => Promise<boolean>
): Promise<boolean> {
  if (receipts.has(receipt.itemId)) {
    return true
  }
  if (!(await notify())) {
    return false
  }
  receipts.record(receipt)
  return true
}

/**
 * Direct delivery from an item's persisted `DirectNotice`. It reads nothing from the offer site's
 * closure or the renderer, so it replays the same after a restart. A deadline delivery says the
 * avatar didn't get to the item, a liaison decision included. Resolves false when the channel
 * isn't ready yet.
 */
export function createAvatarDirectDelivery(deps: {
  channels: AvatarDirectDeliveryChannels
  receipts: AvatarDeliveryReceipts
  /** Told once an item's notice went out, before its receipt is written. */
  onDelivered?: (item: InboxItem, reason: AvatarDirectDeliveryReason) => void
}): AvatarDirectDelivery {
  return {
    deliverHeldItemDirect: (item, reason) => {
      if (item.directNotice === null) {
        return Promise.resolve(true)
      }
      const notice = stampedNotice(item, item.directNotice)
      return notifyWithReceipt(
        deps.receipts,
        { itemId: item.id, channel: notice.channel, notificationId: notificationIdOf(notice) },
        async () => {
          const sent = await sendOnChannel(deps.channels, notice, reason === 'deadline')
          if (sent) {
            deps.onDelivered?.(item, reason)
          }
          return sent
        }
      )
    }
  }
}

/** The native channel's banner, skipped when notifications are off. */
export function deliverNativeAvatarNotice(
  settings: NotificationSettings | null,
  notice: { title: string; body: string; notificationId: string },
  deliver: (
    args: NotificationDispatchRequest,
    options: { title: string; body: string },
    settings: NotificationSettings
  ) => unknown
): void {
  if (settings === null || !settings.enabled) {
    return
  }
  try {
    void Promise.resolve(
      deliver(
        { source: 'avatar', notificationId: notice.notificationId, isActiveWorktree: false },
        { title: notice.title, body: notice.body },
        settings
      )
    ).catch((error: unknown) => console.warn('[avatar] a native notice failed', error))
  } catch (error) {
    console.warn('[avatar] a native notice failed', error)
  }
}
