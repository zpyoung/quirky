import type { ChatSendResult } from '../../../../packages/plugin-sdk/chat-view'
import { useChatComposerSubmit } from '../chat/session/use-chat-composer-submit'
import type { ChatViewKitSession } from './use-chat-view-kit-session'

/** `useChatSend().send`: the composer's own submit, for a chat whose composer would take it. */
export function useChatViewSend(
  session: ChatViewKitSession
): (text: string) => Promise<ChatSendResult> {
  const { wiring, sessionId, target, avatar } = session
  const { controller, install, hostPermission, provisionalLaunch } = wiring
  const { noEngine, engineUnresolved } = session.engine
  const { onSubmit } = useChatComposerSubmit({
    controller,
    sessionId,
    target,
    noEngine,
    engineUnresolved,
    sendBlockedReason: hostPermission.sendBlockedReason ?? install.sendBlockedReason,
    sendThroughLaunch: provisionalLaunch.sendThroughLaunch,
    transportEnabled: provisionalLaunch.transportEnabled,
    working: wiring.stopControls.composer.isWorking,
    onError: wiring.reportComposerError,
    consult: session.consult,
    ...(avatar ? { avatar: { takeMessagePrefix: avatar.takeMessagePrefix } } : {})
  })
  return async (text) => {
    // A disabled composer takes no message either.
    const takesNone = !wiring.composerOffered || install.unavailableHint !== undefined
    if (takesNone || typeof text !== 'string' || text.trim() === '') {
      return 'refused'
    }
    const sent = await onSubmit(text, [])
    return sent === false ? 'refused' : sent === 'queued' ? 'queued' : 'sent'
  }
}
