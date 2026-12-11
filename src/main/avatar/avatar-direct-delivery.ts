import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../shared/notification-settings-types'
import type {
  AvatarDeliveryReceipt,
  DirectNoticeRequest,
  InboxItem
} from '../../shared/avatar/avatar-types'
import { parseExecutionHostId } from '../../shared/execution-host'
import type { AvatarDirectDeliveryReason } from './avatar-hold'
import type { AvatarDeliveryReceipts } from './avatar-hold-persistence'

type StoredNotice = NonNullable<InboxItem['directNotice']>

/** A native notice as offer sites store it: the dispatch request the source would have sent, with its text. */
export type NativeDirectNotice = NotificationDispatchRequest & { title: string; body: string }

/** The three ways a held item reaches you without the avatar. Each is resolved at delivery time. */
export type AvatarDirectDeliveryChannels = {
  /** The desktop's delivery service; null before the window wires it or on a host without one. */
  dispatch(
    request: NotificationDispatchRequest
  ): { delivered: boolean } | Promise<{ delivered: boolean }> | null
  /**
   * The native banner Heimdall and loops use. Resolves false when this host can't show one, and
   * true once it is shown or the user has notifications off.
   */
  native(notice: NativeDirectNotice): boolean | Promise<boolean>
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

/** Accepts the dispatch shape offer sites store, and the source-less shape older items carry. */
function nativeNoticeOf(request: DirectNoticeRequest): NativeDirectNotice | null {
  if (isDispatchRequest(request)) {
    const { holdKey: _held, ...unheld } = request
    return typeof unheld.title === 'string' && typeof unheld.body === 'string'
      ? { ...unheld, title: unheld.title, body: unheld.body }
      : null
  }
  if ('title' in request && 'notificationId' in request) {
    return {
      source: 'avatar',
      title: request.title,
      body: request.body,
      notificationId: request.notificationId,
      isActiveWorktree: false
    }
  }
  return null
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
function stampedNotice(item: InboxItem, notice: StoredNotice): StoredNotice {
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

function notificationIdOf(notice: StoredNotice): string | null {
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
  notice: StoredNotice,
  late: boolean,
  hostId: string
): Promise<boolean> {
  const request = notice.request
  if (request === null) {
    return false
  }
  switch (notice.channel) {
    case 'delivery-service': {
      if (!isDispatchRequest(request)) {
        return false
      }
      const { holdKey: _held, ...unheld } = request
      const result = channels.dispatch(withLateNote(unheld, late))
      if (result === null) {
        return false
      }
      await result
      return true
    }
    case 'native': {
      const native = nativeNoticeOf(request)
      if (native === null) {
        return false
      }
      const host = parseExecutionHostId(hostId)
      return channels.native(
        withLateNote(
          host?.kind === 'runtime'
            ? { ...native, executionHost: host.id, isActiveWorktree: false }
            : native,
          late
        )
      )
    }
    case 'workstream-decision':
      return isDecisionRequest(request)
        ? channels.sendDecisionNow(
            request.workstreamId,
            request.decisionId,
            late ? AVATAR_LATE_NOTE : null
          )
        : false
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
          const sent = await sendOnChannel(
            deps.channels,
            notice,
            reason === 'deadline',
            item.hostId
          )
          if (sent) {
            deps.onDelivered?.(item, reason)
          }
          return sent
        }
      )
    }
  }
}

/**
 * The native channel's banner, sent with the stored request so a click opens its worktree. True
 * once shown or when notifications are off; false when the banner failed to go out.
 */
export async function deliverNativeAvatarNotice(
  settings: NotificationSettings | null,
  notice: NativeDirectNotice,
  deliver: (
    args: NotificationDispatchRequest,
    options: { title: string; body: string },
    settings: NotificationSettings
  ) => unknown
): Promise<boolean> {
  if (settings === null) {
    return false
  }
  if (!settings.enabled) {
    return true
  }
  const { title, body, ...args } = notice
  try {
    await deliver(args, { title, body }, settings)
    return true
  } catch (error) {
    console.warn('[avatar] a native notice failed', error)
    return false
  }
}
