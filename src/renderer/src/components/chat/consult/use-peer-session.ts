import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentSessionOptionsResult } from '../../../../../shared/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'

export type PeerSessionFacts = NonNullable<AgentSessionOptionsResult['peer']>

/**
 * Whether the session is or was another chat's peer, by the host's options answer: the peer when
 * it is, null when it isn't or the host predates peers, undefined until the host answers. A live
 * peer is read again when its tab is shown, when the host status's `optionStamp` moves and on
 * `refresh`, since a Start fresh from any surface retires it.
 */
export function usePeerSession(
  target: RuntimeClientTarget,
  sessionId: string,
  enabled: boolean,
  isVisible: boolean,
  optionStamp: string
): { peer: PeerSessionFacts | null | undefined; refresh: () => void } {
  const [answer, setAnswer] = useState<{
    sessionId: string
    peer: PeerSessionFacts | null
  } | null>(null)
  const [generation, setGeneration] = useState(0)
  const refresh = useCallback(() => setGeneration((value) => value + 1), [])
  const peer = answer?.sessionId === sessionId ? answer.peer : undefined
  const livePeer = peer ? !peer.retired : false
  const livePeerRef = useRef(livePeer)
  useEffect(() => {
    livePeerRef.current = livePeer
  }, [livePeer])

  useEffect(() => {
    if (isVisible && livePeerRef.current) {
      refresh()
    }
  }, [isVisible, refresh])

  useEffect(() => {
    if (livePeerRef.current) {
      refresh()
    }
  }, [optionStamp, refresh])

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
      // a failed first read is no evidence of a peer; a failed re-read keeps what the host said
      .catch(() => {
        if (current) {
          setAnswer((previous) =>
            previous?.sessionId === sessionId ? previous : { sessionId, peer: null }
          )
        }
      })
    return () => {
      current = false
    }
  }, [enabled, generation, sessionId, target])
  return { peer, refresh }
}
