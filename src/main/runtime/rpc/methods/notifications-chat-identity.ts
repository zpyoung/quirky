import { CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type { MobileNotificationEvent } from '../../runtime-mobile-notification-controller'
import type { RpcContext } from '../core'

/**
 * A reader that declared the chat identity capability gets the Chat-worded alert in place of the
 * engine-worded one; every other reader gets the engine wording and never sees the variant.
 */
export function projectNotificationChatIdentity(
  event: MobileNotificationEvent,
  context: Pick<RpcContext, 'clientCapabilities'>
): MobileNotificationEvent {
  if (event.type !== 'notification' || event.chatProviderVariant === undefined) {
    return event
  }
  const { chatProviderVariant, ...engineEvent } = event
  return context.clientCapabilities?.includes(CHAT_PROVIDER_IDENTITY_CLIENT_CAPABILITY) === true
    ? { ...engineEvent, title: chatProviderVariant.title, body: chatProviderVariant.body }
    : engineEvent
}
