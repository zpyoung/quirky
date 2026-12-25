import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type {
  ChatContextChange,
  ChatContextChangeResult,
  ChatContextInspection,
  ChatContextRefusal
} from '../../../../../shared/chat-context/chat-context'
import {
  AGENT_SESSION_CONTEXT_CHANGE_METHOD,
  AGENT_SESSION_CONTEXT_METHOD
} from '../../../../../shared/rpc-contract/structured-agent-session-context-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'

export type ChatContextProblem = ChatContextRefusal | 'not-reached'

export type ChatContextController = {
  context: ChatContextInspection | null
  /** The last read failed; `context` is what an earlier one answered. */
  failed: boolean
  changing: boolean
  problem: ChatContextProblem | null
  reload: () => void
  /** Whether the host made the change. */
  change: (change: ChatContextChange) => Promise<boolean>
}

/** A chat's pinned context as its host has it, read again whenever `turn` changes. */
export function useChatContext(
  target: RuntimeClientTarget,
  sessionId: string,
  turn: string
): ChatContextController {
  const [context, setContext] = useState<ChatContextInspection | null>(null)
  const [failed, setFailed] = useState(false)
  const [changing, setChanging] = useState(false)
  const [problem, setProblem] = useState<ChatContextProblem | null>(null)
  const [reads, setReads] = useState(0)
  /** A read that started before a change must not undo it on screen. */
  const newest = useRef(0)

  useEffect(() => {
    const read = new AbortController()
    const order = ++newest.current
    void callRuntimeRpc<ChatContextInspection>(
      target,
      AGENT_SESSION_CONTEXT_METHOD,
      { sessionId },
      { signal: read.signal }
    )
      .then((next) => {
        if (!read.signal.aborted && order === newest.current) {
          setContext(next)
          setFailed(false)
        }
      })
      .catch(() => {
        if (!read.signal.aborted && order === newest.current) {
          setFailed(true)
        }
      })
    return () => read.abort()
  }, [reads, sessionId, target, turn])

  const reload = useCallback(() => setReads((count) => count + 1), [])
  const change = useCallback(
    async (next: ChatContextChange): Promise<boolean> => {
      setChanging(true)
      setProblem(null)
      try {
        const result = await callRuntimeRpc<ChatContextChangeResult>(
          target,
          AGENT_SESSION_CONTEXT_CHANGE_METHOD,
          { sessionId, change: next }
        )
        if (result.ok) {
          newest.current++
          setContext(result.context)
          setFailed(false)
          return true
        }
        setProblem(result.reason)
        if (result.reason === 'changed') {
          reload()
        }
        return false
      } catch {
        setProblem('not-reached')
        return false
      } finally {
        setChanging(false)
      }
    },
    [reload, sessionId, target]
  )
  return { context, failed, changing, problem, reload, change }
}
