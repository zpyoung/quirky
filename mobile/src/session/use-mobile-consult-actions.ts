import { useMemo } from 'react'
import {
  createMobileConsultActions,
  type MobileConsultActions
} from './mobile-native-chat-consult-actions'
import type { useMobileStructuredAgentOptions } from './use-mobile-structured-agent-options'

type PeerOptions = Pick<
  ReturnType<typeof useMobileStructuredAgentOptions>,
  'peerSession' | 'refreshPeerSession'
>

/** Null when the host serves no consults. In a peer's own tab the actions reach its lead chat. */
export function useMobileConsultActions({
  client,
  sessionId,
  served,
  peerSession,
  refreshPeerSession,
  stateRef
}: PeerOptions & {
  client: Parameters<typeof createMobileConsultActions>[0]['client'] | null
  sessionId: string | null
  served: boolean
  stateRef: { readonly current: { fence: number | null } }
}): MobileConsultActions | null {
  const leadSessionId = peerSession?.leadSessionId ?? sessionId
  const servesAsPeer = peerSession != null
  return useMemo(() => {
    if (!served || !client || !sessionId || !leadSessionId) {
      return null
    }
    const actions = createMobileConsultActions({
      client,
      sessionId,
      leadSessionId,
      fence: () => stateRef.current.fence
    })
    if (!servesAsPeer) {
      return actions
    }
    return {
      ...actions,
      startFresh: async (peerKey) => {
        const outcome = await actions.startFresh(peerKey)
        if (outcome.status === 'accepted') {
          refreshPeerSession()
        }
        return outcome
      }
    }
  }, [client, leadSessionId, refreshPeerSession, served, servesAsPeer, sessionId, stateRef])
}
