import { useEffect } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useChatViewKitSlice } from '../chat-view-kit/chat-view-kit-store'
import { useStableCallback } from '../chat-view-kit/use-stable-callback'
import { ChatSlotStatusSurface } from './ChatSlotStatusSurface'
import {
  PLUGIN_VIEW_WAIT_SECONDS,
  startPluginChatViewWaitLimit
} from './plugin-chat-view-wait-limit'

/** Stands in while a view's own component waits, and reports one that waits too long. */
export function PluginChatViewWaiting({
  sessionId,
  target,
  onOverdue
}: {
  sessionId: string
  target: RuntimeClientTarget
  onOverdue: (detail: string) => void
}): React.JSX.Element {
  const { status, loadingOlder } = useChatViewKitSlice('session').wiring.controller
  // a view may be waiting on the chat itself, which is Quirky's time and not the view's
  const reading = status === 'idle' || status === 'loading' || loadingOlder
  const overdue = useStableCallback(() =>
    onOverdue(`The view kept the chat waiting for ${PLUGIN_VIEW_WAIT_SECONDS} seconds`)
  )
  useEffect(() => (reading ? undefined : startPluginChatViewWaitLimit(overdue)), [reading, overdue])
  return (
    <ChatSlotStatusSurface state="loading" surface="tab" sessionId={sessionId} target={target} />
  )
}
