import type { ConnectionState } from '../transport/types'
import type { MobileSessionTab } from './mobile-session-route-types'

/** The active tab's host-vouched Claude cache deadline; none while disconnected or from an older host. */
export function activeTabCacheDeadline(
  tab: MobileSessionTab | undefined,
  connState: ConnectionState
): number | undefined {
  return connState === 'connected' && (tab?.type === 'terminal' || tab?.type === 'agent-session')
    ? tab.promptCacheExpiresAt
    : undefined
}
