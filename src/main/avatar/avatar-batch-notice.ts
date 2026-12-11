import { activeNotificationsById } from '../ipc/native-notification-lifecycle'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { AvatarBatchNotice } from './avatar-pass'

const SUMMARY_MAX = 200

/**
 * Shows a batch's "N need you" under its stable id. False only when nothing can show
 * notifications yet; your notification settings deciding not to show it still counts as shown.
 */
export async function dispatchAvatarBatchNotice(notice: AvatarBatchNotice): Promise<boolean> {
  const service = getActiveNotificationDeliveryService()
  if (service === null) {
    return false
  }
  await service.dispatch({
    source: 'avatar',
    notificationId: notice.notificationId,
    title: `${notice.count} need${notice.count === 1 ? 's' : ''} you`,
    body: notice.summary?.slice(0, SUMMARY_MAX) ?? 'The avatar passed these to you.'
  })
  return true
}

/** Closes the batch's desktop banner and its phone alert. */
export function dismissAvatarNotification(
  runtime: { dismissSingleUseMobileNotification(id: string): Promise<boolean> },
  notificationId: string
): Promise<boolean> {
  activeNotificationsById.get(notificationId)?.notification.close()
  return runtime.dismissSingleUseMobileNotification(notificationId)
}
