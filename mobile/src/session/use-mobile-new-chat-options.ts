import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import {
  applyStructuredAgentSessionModelCatalog,
  commitStructuredAgentSessionOption,
  createStructuredAgentSessionOptionState,
  settleStructuredAgentSessionBuiltinCatalog,
  structuredAgentSessionModelOffers,
  type StructuredAgentSessionOptionState
} from '../../../src/shared/structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../../../src/shared/structured-agent-session-option-view'
import { structuredAgentSessionOwnValue } from '../../../src/shared/structured-agent-session-option-state'
import { structuredAgentSessionSeedCatalog } from '../../../src/shared/structured-agent-session-seed-catalog'
import type { RpcClient } from '../transport/rpc-client'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

export type NewChatOptionId = 'model' | 'effort'

function seededState(
  agent: string,
  startModel: string | undefined
): StructuredAgentSessionOptionState {
  const state = createStructuredAgentSessionOptionState(
    agent,
    structuredAgentSessionSeedCatalog(agent)
  )
  return startModel ? commitStructuredAgentSessionOption(state, 'model', startModel) : state
}

/**
 * The model and effort a chat that doesn't exist yet can start on, read from the host's model
 * catalog for `engine`. Nothing here talks to a session: the picks only travel with the launch.
 */
export function useMobileNewChatOptions(args: {
  client: RpcClient | null
  worktreeId: string
  engine: string | null
  /** The model the owner's "New chats start on" names; applies only while it is the engine's. */
  startModel?: string
}) {
  const { client, worktreeId, engine, startModel } = args
  const [state, setState] = useState(() => seededState(engine ?? 'claude', startModel))
  const [stateEngine, setStateEngine] = useState(engine)

  // Reset during render so a new engine never paints the previous engine's picks.
  if (engine !== stateEngine) {
    setStateEngine(engine)
    setState(seededState(engine ?? 'claude', undefined))
  }

  useEffect(() => {
    if (!client || !engine) {
      return
    }
    let stale = false
    const seed = structuredAgentSessionSeedCatalog(engine)
    callAgentSession<AgentSessionModelCatalogResult>(client, 'agentSession.modelCatalog', {
      agent: engine,
      worktree: `id:${worktreeId}`
    })
      .then((catalog) => {
        if (!stale) {
          setState((current) =>
            applyStructuredAgentSessionModelCatalog(current, seed, catalog, { newLaunch: true })
          )
        }
      })
      // An older host refuses the read; the built-in list stands, naming nothing.
      .catch(() => {
        if (!stale) {
          setState((current) => settleStructuredAgentSessionBuiltinCatalog(current))
        }
      })
    return () => {
      stale = true
    }
  }, [client, engine, worktreeId])

  const descriptors = useMemo(() => {
    const snapshot: SessionOptionDescriptor[] = structuredAgentSessionShownSnapshot(state)
    const selectable = (id: NewChatOptionId): SessionOptionDescriptor | undefined =>
      snapshot.find(
        (descriptor) =>
          descriptor.id === id &&
          descriptor.kind.type === 'select' &&
          descriptor.kind.choices.length > 0
      )
    return { model: selectable('model'), effort: selectable('effort') }
  }, [state])

  const pick = useCallback((id: NewChatOptionId, value: string) => {
    setState((current) => {
      const next = commitStructuredAgentSessionOption(current, id, value)
      const effort = structuredAgentSessionOwnValue(next.record, 'effort')
      if (
        id !== 'model' ||
        effort === undefined ||
        structuredAgentSessionModelOffers(next, value, 'effort', effort)
      ) {
        return { ...next }
      }
      // The new model doesn't offer the picked effort, and no host exists yet to reconcile it.
      const values = Object.fromEntries(
        Object.entries(next.record.values).filter(([key]) => key !== 'effort')
      )
      return { ...next, record: { ...next.record, values } }
    })
  }, [])

  const picks = useMemo(
    () => ({
      model: structuredAgentSessionOwnValue(state.record, 'model'),
      effort: structuredAgentSessionOwnValue(state.record, 'effort')
    }),
    [state]
  )

  return { descriptors, picks, pick }
}
