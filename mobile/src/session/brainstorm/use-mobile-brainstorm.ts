import { useMemo } from 'react'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import type { RpcClient } from '../../transport/rpc-client'
import { selectMobileBrainstorm, type MobileBrainstormSnapshot } from './mobile-brainstorm-model'
import {
  createMobileBrainstormActions,
  type MobileBrainstormActions
} from './mobile-brainstorm-operations'

export type MobileBrainstorm = {
  snapshot: MobileBrainstormSnapshot
  /** Null when the chat has no host to ask, which leaves the cards read-only. */
  actions: MobileBrainstormActions | null
}

/**
 * A chat's brainstorm for the phone: its steps and state from the journal the chat already holds,
 * and the host calls that answer them. It opens no stream of its own.
 */
export function useMobileBrainstorm({
  items,
  source
}: {
  items: readonly AgentJournalRenderItem[] | undefined
  source: { client: RpcClient; sessionId: string } | null
}): MobileBrainstorm {
  const snapshot = useMemo(() => selectMobileBrainstorm(items), [items])
  const client = source?.client
  const sessionId = source?.sessionId
  const actions = useMemo(
    () => (client && sessionId ? createMobileBrainstormActions({ client, sessionId }) : null),
    [client, sessionId]
  )
  return useMemo(() => ({ snapshot, actions }), [snapshot, actions])
}
