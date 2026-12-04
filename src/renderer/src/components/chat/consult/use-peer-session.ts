import { useEffect, useState } from 'react'
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'

export type PeerSessionFacts = NonNullable<AgentSessionOptionsResult['peer']>

/**
 * Whether the session serves as another chat's peer, by the host's options answer: the peer
 * when it does, null when it doesn't or the host predates peers, undefined until the host answers.
 * Read once per session, since a session never becomes or stops being a peer.
 */
export function usePeerSession(
  target: RuntimeClientTarget,
  sessionId: string,
  enabled: boolean
): PeerSessionFacts | null | undefined {
  const [answer, setAnswer] = useState<{
    sessionId: string
    peer: PeerSessionFacts | null
  } | null>(null)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let current = true
    callStructuredAgentSession<AgentSessionOptionsResult>(target, 'agentSession.options', {
      sessionId
    })
      .then((result) => {
        if (current) {
          setAnswer({ sessionId, peer: result.peer ?? null })
        }
      })
      // a failed read is no evidence of a peer; the chat keeps its composer
      .catch(() => {
        if (current) {
          setAnswer({ sessionId, peer: null })
        }
      })
    return () => {
      current = false
    }
  }, [enabled, sessionId, target])
  return answer?.sessionId === sessionId ? answer.peer : undefined
}

/** The peer's key when the host names it, which Start fresh from the peer's own tab needs. */
export function peerSessionKey(peer: PeerSessionFacts): string | null {
  return 'peerKey' in peer && typeof peer.peerKey === 'string' ? peer.peerKey : null
}
