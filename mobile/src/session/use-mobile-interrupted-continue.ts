import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session-journal-types'
import { latestNativeChatQuirkyStopCut } from '../../../src/shared/native-chat-quirky-stop-cut'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

export type MobileInterruptedContinue = {
  unavailable: string | null
  run: () => Promise<void>
}

export function useMobileInterruptedContinue(input: {
  client: RpcClient | null
  sessionId: string | null
  sessionKey: string
  supported: boolean | null
  connected: boolean
  busy: boolean
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  reportError: (text: string) => void
  refresh: () => void
}): MobileInterruptedContinue | undefined {
  const { client, sessionId, sessionKey, supported, connected, busy, items, submissions } = input
  const cut = useMemo(() => latestNativeChatQuirkyStopCut(items, submissions), [items, submissions])
  const turnItemId = cut?.turnItemId
  const key = turnItemId ? JSON.stringify([sessionKey, turnItemId]) : null
  const latest = useRef({ key, input })
  useLayoutEffect(() => {
    latest.current = { key, input }
  }, [key, input])
  const flight = useRef(new Set<string>())
  const [spent, setSpent] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  if (!key || !turnItemId || !sessionId || spent === key) {
    return undefined
  }
  const unavailable =
    supported === false
      ? 'Update the host to continue this reply.'
      : !supported || !connected || !client
        ? 'Continue is not ready yet.'
        : busy || pending === key
          ? 'Wait for the current chat action to finish.'
          : null
  return {
    unavailable,
    run: async () => {
      const current = latest.current
      if (
        unavailable ||
        !client ||
        current.key !== key ||
        current.input.client !== client ||
        current.input.busy ||
        !current.input.connected ||
        !current.input.supported ||
        flight.current.has(key)
      ) {
        return
      }
      flight.current.add(key)
      setPending(key)
      try {
        const result = await callAgentSession<{ outcome: string }>(
          client,
          'agentSession.continueInterrupted',
          { sessionId, turnItemId }
        )
        if (latest.current.key !== key) {
          return
        }
        if (result.outcome === 'refused') {
          current.input.reportError('The agent could not continue this reply.')
        } else {
          setSpent(key)
          if (result.outcome === 'unknown') {
            current.input.reportError(
              'Continue could not be confirmed. Check the chat before sending again.'
            )
          }
        }
      } catch (error) {
        if (latest.current.key === key) {
          if (isRpcDeliveryUnknown(error)) {
            setSpent(key)
            current.input.reportError(
              'Continue could not be confirmed. Check the chat before sending again.'
            )
          } else {
            current.input.reportError('The agent could not continue this reply.')
          }
        }
      } finally {
        flight.current.delete(key)
        setPending((previous) => (previous === key ? null : previous))
        if (latest.current.key === key) {
          current.input.refresh()
        }
      }
    }
  }
}
