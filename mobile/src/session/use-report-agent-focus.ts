import { useFocusEffect } from 'expo-router'
import { useCallback, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  AVATAR_FOCUS_TTL_MS,
  type AgentTarget
} from '../../../src/shared/avatar/avatar-agent-contract'
import type { UnvalidatedRpcRequestPort } from '../transport/unvalidated-rpc-request-port'

const REPORT_INTERVAL_MS = AVATAR_FOCUS_TTL_MS / 2

function sendFocus(client: UnvalidatedRpcRequestPort, focus: AgentTarget | null): void {
  // an older host has no client.reportFocus; focus is only a courtesy check
  void client.sendRequest('client.reportFocus', { target: focus }).catch(() => {})
}

function subscribeAppState(onChange: () => void): () => void {
  const subscription = AppState.addEventListener('change', onChange)
  return () => subscription.remove()
}

function appIsActive(): boolean {
  return AppState.currentState === 'active'
}

/**
 * Tells the chat's host that you are looking at it, so the avatar holds messages that would
 * interrupt you. Reports while the chat's screen is focused and the app is active, repeats before the host's
 * report expires, and withdraws it when you leave. The host drops it on disconnect, so a
 * reconnect reports again.
 */
export function useReportAgentFocus({
  client,
  sessionId,
  connected
}: {
  client: UnvalidatedRpcRequestPort | null
  sessionId: string | null
  connected: boolean
}): void {
  const active = useSyncExternalStore(subscribeAppState, appIsActive, () => true)
  useFocusEffect(
    useCallback(() => {
      if (client === null || sessionId === null || !connected || !active) {
        return undefined
      }
      const report = (): void => sendFocus(client, { kind: 'chat', sessionId })
      report()
      const timer = setInterval(report, REPORT_INTERVAL_MS)
      return () => {
        clearInterval(timer)
        sendFocus(client, null)
      }
    }, [active, client, connected, sessionId])
  )
}
