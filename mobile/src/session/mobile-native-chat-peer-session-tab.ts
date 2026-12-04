import type { RpcClient } from '../transport/rpc-client'
import type { MobileSessionTab } from './mobile-session-route-types'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

/**
 * Opens a peer's session as a normal chat tab: the host reveals it, which publishes its tab, and
 * the phone moves to that tab once its list carries it. False when the host wouldn't reveal it.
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
  await input.fetchSessionTabs().catch(() => undefined)
  const tab = input
    .getTabs()
    .find((each) => each.type === 'agent-session' && each.sessionId === peerSessionId)
  if (tab) {
    input.switchSessionTab(tab)
  }
  return true
}
