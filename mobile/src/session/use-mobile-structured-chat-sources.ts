import { useMemo } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

/** Where a structured chat's visuals and rewind undo are read from; null without a client. */
export function useMobileStructuredChatSources(args: {
  client: RpcClient | null
  sessionId: string | null
  epoch: string | null
  rewindUndoServed: boolean
}): {
  visualSource: MobileNativeChatVisualSource | null
  rewindUndoSource?: MobileNativeChatVisualSource & { epoch: string }
} {
  const { client, sessionId, epoch, rewindUndoServed } = args
  const visualSource = useMemo<MobileNativeChatVisualSource | null>(
    () => (client && sessionId ? { client, sessionId } : null),
    [client, sessionId]
  )
  const rewindUndoSource = useMemo(
    () => (rewindUndoServed && visualSource && epoch ? { ...visualSource, epoch } : undefined),
    [epoch, rewindUndoServed, visualSource]
  )
  return { visualSource, ...(rewindUndoSource ? { rewindUndoSource } : {}) }
}
