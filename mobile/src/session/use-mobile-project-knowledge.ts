import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  KnowledgeChange,
  KnowledgeChangeResult,
  KnowledgeEvent,
  KnowledgeRefusal,
  ProjectKnowledgeInspection
} from '../../../src/shared/project-knowledge/project-knowledge'
import {
  AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  AGENT_SESSION_KNOWLEDGE_METHOD
} from '../../../src/shared/rpc-contract/structured-agent-session-knowledge-params'
import type { RpcClient } from '../transport/rpc-client'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

export type MobileKnowledgeSource = { client: RpcClient; sessionId: string }

export type MobileProjectKnowledge = {
  inspection: ProjectKnowledgeInspection | null
  changing: boolean
  problem: KnowledgeRefusal | 'not-reached' | null
  /** Whether the host made the change. */
  change: (change: KnowledgeChange) => Promise<boolean>
  history: (id: string) => Promise<readonly KnowledgeEvent[]>
}

/** What the chat's project has learned, read again whenever the chat stops working. */
export function useMobileProjectKnowledge(
  { client, sessionId }: MobileKnowledgeSource,
  busy: boolean
): MobileProjectKnowledge {
  const [inspection, setInspection] = useState<ProjectKnowledgeInspection | null>(null)
  const [changing, setChanging] = useState(false)
  const [problem, setProblem] = useState<MobileProjectKnowledge['problem']>(null)
  /** A read that started before a change must not undo it on screen. */
  const newest = useRef(0)

  const read = useCallback(async (): Promise<void> => {
    const order = ++newest.current
    const next = await callAgentSession<ProjectKnowledgeInspection>(
      client,
      AGENT_SESSION_KNOWLEDGE_METHOD,
      { sessionId }
    )
    if (order === newest.current) {
      setInspection(next)
    }
  }, [client, sessionId])

  useEffect(() => {
    if (!busy) {
      // What was read before stays on screen; the next end of a turn asks again.
      void read().catch(() => {})
    }
    return () => {
      newest.current++
    }
  }, [busy, read])

  const change = useCallback(
    async (next: KnowledgeChange): Promise<boolean> => {
      setChanging(true)
      setProblem(null)
      try {
        const result = await callAgentSession<KnowledgeChangeResult>(
          client,
          AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
          { sessionId, change: next }
        )
        if (result.ok) {
          newest.current++
          setInspection(result.knowledge)
          return true
        }
        setProblem(result.reason)
        if (result.reason === 'changed') {
          await read()
        }
        return false
      } catch {
        setProblem('not-reached')
        return false
      } finally {
        setChanging(false)
      }
    },
    [client, read, sessionId]
  )
  const history = useCallback(
    async (historyOf: string): Promise<readonly KnowledgeEvent[]> => {
      const past = await callAgentSession<ProjectKnowledgeInspection>(
        client,
        AGENT_SESSION_KNOWLEDGE_METHOD,
        { sessionId, historyOf }
      )
      return past.history?.events ?? []
    },
    [client, sessionId]
  )
  return { inspection, changing, problem, change, history }
}
