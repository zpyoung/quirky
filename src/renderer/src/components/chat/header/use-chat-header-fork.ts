import { useState } from 'react'
import { toast } from 'sonner'
import { forkStructuredAgentSession } from '@/runtime/structured-agent-session-v1-chat-client'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { forkFailureWords } from '../session/use-chat-fork'

export type ChatHeaderFork = { forking: boolean; run: () => void }

/** The header's Fork of the whole chat; undefined where its host offers none. */
export function useChatHeaderFork(args: {
  target: RuntimeClientTarget
  sessionId: string
  /** The host advertises `agentSession.fork`. */
  available: boolean
  onForked: ((sessionId: string, agent?: string) => void) | undefined
}): ChatHeaderFork | undefined {
  const { target, sessionId, available, onForked } = args
  const [forking, setForking] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  if (!available || unsupported) {
    return undefined
  }
  return {
    forking,
    run: () => {
      setForking(true)
      void forkStructuredAgentSession(target, sessionId)
        .then((result) => {
          if (result.ok) {
            onForked?.(result.sessionId)
            return
          }
          setUnsupported(result.reason === 'unsupported')
          toast.error(forkFailureWords(result.reason))
        })
        .finally(() => setForking(false))
    }
  }
}
