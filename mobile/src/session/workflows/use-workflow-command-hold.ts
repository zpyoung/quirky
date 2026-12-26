import { useEffect, useState } from 'react'
import { createWorkflowCommandHold } from '../../../../src/shared/plugins/workflow-command-hold'
import type { MobileChatFollowUpIntent } from '../mobile-native-chat-follow-up-preference'

type SendArgs = [text: string, intent?: MobileChatFollowUpIntent]
type Send = (...args: SendArgs) => Promise<boolean>

/**
 * `send`, but a `/` message sent while `pending` waits until the chat's workflows are known, then
 * goes through the send of that moment. A chat left first keeps the draft.
 */
export function useWorkflowCommandHold(pending: boolean, surfaceId: string, send: Send): Send {
  const [held] = useState(() => createWorkflowCommandHold<SendArgs, boolean>())
  useEffect(() => {
    held.track(send)
    if (!pending) {
      held.release(true)
    }
  }, [held, pending, send])
  useEffect(() => () => held.release(false), [held, surfaceId])
  return async (text, intent) =>
    pending && text.startsWith('/') ? held.hold(text, intent) : send(text, intent)
}
