import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session-wire'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../src/shared/native-chat-session-options'
import { getAgentSessionOptionLaunchCatalog } from '../../../src/shared/agent-session-option-launch'
import { isTuiAgent } from '../../../src/shared/tui-agent-config'
import { encodeStructuredAgentSessionOptionValue } from '../../../src/shared/structured-agent-session-option-codec'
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

type LaunchOptionId = 'model' | 'effort' | 'fastMode' | 'serviceTier'

export function isLaunchOptionId(id: string): id is LaunchOptionId {
  return id === 'model' || id === 'effort' || id === 'fastMode' || id === 'serviceTier'
}

function launchCatalog(agent: string, terminal: boolean) {
  return (
    (terminal && isTuiAgent(agent) ? getAgentSessionOptionLaunchCatalog(agent) : undefined) ??
    structuredAgentSessionSeedCatalog(agent)
  )
}

function seededState(
  agent: string,
  startModel: string | undefined,
  startOptions: Readonly<Record<string, SessionOptionValue>> | undefined,
  terminal: boolean
): StructuredAgentSessionOptionState {
  let state = createStructuredAgentSessionOptionState(agent, launchCatalog(agent, terminal))
  if (startModel) {
    state = commitStructuredAgentSessionOption(state, 'model', startModel)
  }
  for (const [id, value] of Object.entries(startOptions ?? {})) {
    const wire = isLaunchOptionId(id) ? encodeStructuredAgentSessionOptionValue(id, value) : null
    if (wire !== null) {
      state = commitStructuredAgentSessionOption(state, id, wire)
    }
  }
  return state
}

/**
 * Options for a launch that does not have a session yet. The catalog comes from the workspace's
 * host and each pick stays in this draft until the launch.
 */
export function useMobileAgentLaunchOptions(args: {
  client: RpcClient | null
  worktreeId: string
  engine: string | null
  /** An optional host default for the selected agent. */
  startModel?: string
  startOptions?: Readonly<Record<string, SessionOptionValue>>
  terminal?: boolean
}) {
  const { client, worktreeId, engine, startModel, startOptions, terminal = false } = args
  const [state, setState] = useState(() =>
    seededState(engine ?? 'claude', startModel, startOptions, terminal)
  )
  const [owner, setOwner] = useState({ client, worktreeId, engine })
  if (owner.client !== client || owner.worktreeId !== worktreeId || owner.engine !== engine) {
    setOwner({ client, worktreeId, engine })
    const sameAgent = owner.engine === engine
    setState(
      seededState(
        engine ?? 'claude',
        sameAgent ? startModel : undefined,
        sameAgent ? startOptions : undefined,
        terminal
      )
    )
  }

  useEffect(() => {
    if (!client || !engine) {
      return
    }
    let stale = false
    const seed = launchCatalog(engine, terminal)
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
  }, [client, engine, terminal, worktreeId])

  const snapshot = useMemo(() => structuredAgentSessionShownSnapshot(state), [state])
  const descriptors = useMemo(() => {
    const selectable = (id: LaunchOptionId): SessionOptionDescriptor | undefined =>
      snapshot.find(
        (descriptor) =>
          descriptor.id === id &&
          descriptor.kind.type === 'select' &&
          descriptor.kind.choices.length > 0
      )
    return { model: selectable('model'), effort: selectable('effort') }
  }, [snapshot])

  const pick = useCallback((id: LaunchOptionId, value: SessionOptionValue) => {
    const wire = encodeStructuredAgentSessionOptionValue(id, value)
    if (wire === null) {
      return
    }
    setState((current) => {
      const next = commitStructuredAgentSessionOption(current, id, wire)
      if (id === 'model') {
        for (const [key, option] of Object.entries(next.record.values)) {
          if (
            key !== 'model' &&
            !structuredAgentSessionModelOffers(next, wire, key, option.value)
          ) {
            delete next.record.values[key]
          }
        }
      }
      return next
    })
  }, [])

  const picks = useMemo(
    () => ({
      model: structuredAgentSessionOwnValue(state.record, 'model'),
      effort: structuredAgentSessionOwnValue(state.record, 'effort'),
      serviceTier: structuredAgentSessionOwnValue(state.record, 'serviceTier'),
      fastMode:
        state.record.values.fastMode?.source !== 'default' &&
        typeof state.record.values.fastMode?.value === 'boolean'
          ? state.record.values.fastMode.value
          : undefined
    }),
    [state]
  )

  return { descriptors, picks, pick, snapshot }
}
