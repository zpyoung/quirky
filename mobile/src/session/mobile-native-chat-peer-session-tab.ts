import type { RpcClient } from '../transport/rpc-client'
import type { MobileSessionTab } from './mobile-session-route-types'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

const TAB_READS = 4
const TAB_READ_GAP_MS = 400

/**
 * Opens a peer's session as a normal chat tab: the host reveals it, which publishes its tab, and
 * the phone moves to that tab once its list carries it. False when the host wouldn't reveal it;
 * true once revealed, even if the tab is slow to reach this phone's list, where it still lands.
 */
export async function openMobilePeerSessionTab(input: {
  client: RpcClient
  peerSessionId: string
  fetchSessionTabs: () => Promise<void>
  getTabs: () => readonly MobileSessionTab[]
  switchSessionTab: (tab: MobileSessionTab) => void
}): Promise<boolean> {
  const { client, peerSessionId } = input
  try {
    const reply = await callAgentSession<{ ok?: boolean } | null>(client, 'agentSession.reveal', {
      sessionId: peerSessionId
    })
    if (reply?.ok !== true) {
      return false
    }
  } catch {
    return false
  }
  // the host may publish the revealed tab a moment after it answers
  for (let attempt = 0; attempt < TAB_READS; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, TAB_READ_GAP_MS))
    }
    await input.fetchSessionTabs().catch(() => undefined)
    const tab = input
      .getTabs()
      .find((each) => each.type === 'agent-session' && each.sessionId === peerSessionId)
    if (tab) {
      input.switchSessionTab(tab)
      return true
    }
  }
  return true
}
