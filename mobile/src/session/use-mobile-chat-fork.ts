import { useMemo, useRef, useState } from 'react'
import { completedChatResponses } from '../../../src/shared/agent-session-fork-boundary'
import { AGENT_SESSION_COMPLETED_FORK_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionHistoryResult } from '../../../src/shared/agent-session-wire'
import type {
  AgentSessionCompletedFork,
  AgentSessionForkResult
} from '../../../src/shared/rpc-contract/structured-agent-session-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../src/shared/structured-agent-session-mutation'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from './structured-session-operation-id'
import type { MobileSessionTab } from './mobile-session-route-types'

export type MobileChatFork = {
  supported: boolean
  unavailable: string | null
  pending: boolean
  latest: string | undefined
  responses: ReadonlyMap<string, number>
  reportError: (message: string) => void
  run: (completed: AgentSessionCompletedFork) => Promise<boolean>
}

export function useMobileChatFork(args: {
  client: RpcClient | null | undefined
  sessionId: string | null
  hostCapabilities: readonly string[] | null | undefined
  connected: boolean
  working: boolean
  items: readonly AgentJournalRenderItem[] | undefined
  getGeneration: () => number
  fetchTabs: () => Promise<void>
  getTabs: () => readonly MobileSessionTab[]
  switchTab: (tab: MobileSessionTab) => void
  reportError: (message: string) => void
}): MobileChatFork {
  const {
    client,
    sessionId,
    hostCapabilities,
    connected,
    working,
    items,
    getGeneration,
    reportError
  } = args
  const supported =
    hostCapabilities?.includes(AGENT_SESSION_COMPLETED_FORK_RUNTIME_CAPABILITY) === true
  const unavailable =
    !supported && hostCapabilities
      ? 'Update the host to fork from a finished response.'
      : !client || !sessionId || !connected || !supported
        ? 'Fork is not ready yet.'
        : null
  const responses = useMemo(() => completedChatResponses(items ?? [], working), [items, working])
  let latest: string | undefined
  for (const id of responses.keys()) {
    latest = id
  }
  const pendingSessions = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())
  const run = async (completed: AgentSessionCompletedFork): Promise<boolean> => {
    if (unavailable || !client || !sessionId) {
      reportError(unavailable ?? 'Fork is not ready yet.')
      return false
    }
    if (pendingSessions.current.has(sessionId)) {
      reportError('Forking this chat…')
      return false
    }
    const throughItemId = completed.throughItemId ?? latest
    if (!throughItemId || !responses.has(throughItemId)) {
      reportError(
        working
          ? 'Wait for the first reply to finish, then try again.'
          : 'Fork is available after the first finished reply.'
      )
      return false
    }
    const generation = getGeneration()
    const report = (message: string) => {
      if (getGeneration() === generation) {
        reportError(message)
      }
    }
    pendingSessions.current.add(sessionId)
    setPending(new Set(pendingSessions.current))
    let submitted = false
    try {
      const history = await callAgentSession<AgentSessionHistoryResult>(
        client,
        'agentSession.history',
        {
          sessionId,
          direction: 'tail',
          limit: 1
        }
      )
      if (!history.ok || typeof history.page.fence !== 'number' || getGeneration() !== generation) {
        report('Fork is not ready yet.')
        return false
      }
      const fields = {
        completed: { ...completed, throughItemId },
        ...(completed.sideQuestion !== undefined ? { title: 'Side chat' } : {})
      }
      submitted = true
      const result = await callAgentSession<AgentSessionForkResult>(
        client,
        'agentSession.fork',
        {
          ...fields,
          envelope: {
            sessionId,
            clientOperationId: structuredSessionOperationId(),
            expectedRuntimeFence: history.page.fence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.fork',
              sessionId,
              fields
            })
          }
        },
        30_000,
        { failWhenDisconnected: true }
      )
      if (!result.ok) {
        report(
          result.reason === 'original-unavailable'
            ? 'The original response is no longer available to fork.'
            : result.reason === 'busy' || result.reason === 'no-response'
              ? 'That response is no longer available to fork.'
              : 'Could not fork this chat.'
        )
        return false
      }
      if (completed.sideQuestion && result.questionAccepted !== true) {
        report(
          result.questionAccepted === false
            ? 'The side chat did not send the question. Check its queue before trying again.'
            : 'Check the side chat before sending the question again.'
        )
        return false
      }
      void args.fetchTabs().then(
        () => {
          if (getGeneration() !== generation) {
            return
          }
          const tab = args
            .getTabs()
            .find((entry) => entry.type === 'agent-session' && entry.sessionId === result.sessionId)
          if (tab) {
            args.switchTab(tab)
          } else {
            report('Chat forked. Open it from the tab list when it appears.')
          }
        },
        () => report('Chat forked. Open it from the tab list when it appears.')
      )
      return true
    } catch (error) {
      report(
        submitted && isRpcDeliveryUnknown(error)
          ? 'Could not confirm the fork. Check your chat tabs before trying again.'
          : 'Could not fork this chat.'
      )
      return false
    } finally {
      pendingSessions.current.delete(sessionId)
      setPending(new Set(pendingSessions.current))
    }
  }
  return {
    supported,
    unavailable,
    latest,
    responses,
    reportError,
    pending: sessionId !== null && pending.has(sessionId),
    run
  }
}
