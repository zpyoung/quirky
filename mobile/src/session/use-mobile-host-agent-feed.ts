import { useCallback, useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import { mobileHostAgentFeed, type MobileHostAgentFeedSnapshot } from './mobile-host-agent-feed'

const noSubscription = (): (() => void) => () => {}

/** The host's live agent list and availability; null where `enabled` says it runs no plugins. */
export function useMobileHostAgentFeed(
  client: RpcClient | null,
  hostId: string | null | undefined,
  enabled: boolean
): MobileHostAgentFeedSnapshot | null {
  const feed = enabled && client && hostId ? mobileHostAgentFeed(client, hostId) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : noSubscription()),
    [feed]
  )
  const read = (): MobileHostAgentFeedSnapshot | null => feed?.getSnapshot() ?? null
  return useSyncExternalStore(subscribe, read, read)
}
