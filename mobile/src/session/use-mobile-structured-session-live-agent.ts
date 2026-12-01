import { useCallback, useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import { mobileStructuredSessionStatusFeed } from './mobile-structured-session-status-feed'

const noSubscription = (): (() => void) => () => {}

/**
 * The agent driving session `sessionId` now, from the host's status stream. A chat can change
 * harness after its tab was created, so the tab's agent is only the answer until the stream
 * speaks. `enabled` carries the host's status-feed capability and a live connection.
 */
export function useMobileStructuredSessionLiveAgent(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  tabAgent: string | null
}): string | null {
  const { client, sessionId, enabled, tabAgent } = args
  const feed = enabled && client && sessionId ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : noSubscription()),
    [feed]
  )
  const readAgent = (): string | null =>
    (feed && sessionId ? feed.getSnapshot().get(sessionId)?.agent : undefined) ?? tabAgent
  return useSyncExternalStore(subscribe, readAgent, readAgent)
}
