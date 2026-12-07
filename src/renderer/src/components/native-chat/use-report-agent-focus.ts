import { useEffect, useSyncExternalStore } from 'react'
import { isQuirkyWindowForegroundFocused } from '@/components/terminal-pane/terminal-notification-pane-visibility'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  AVATAR_FOCUS_TTL_MS,
  type AgentTarget
} from '../../../../shared/avatar/avatar-agent-contract'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const REPORT_INTERVAL_MS = AVATAR_FOCUS_TTL_MS / 2

// The host keeps one report per connection, so the session it was last told about decides
// whether a stopping chat may clear it.
const reportedSessionByHost = new Map<string, string>()

function hostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

function sendFocus(target: RuntimeClientTarget, focus: AgentTarget | null): void {
  // an older host has no client.reportFocus; focus is only a courtesy check
  void callRuntimeRpc(target, 'client.reportFocus', { target: focus }).catch(() => {})
}

function subscribeWindowForeground(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  window.addEventListener('focus', onChange)
  window.addEventListener('blur', onChange)
  return () => {
    document.removeEventListener('visibilitychange', onChange)
    window.removeEventListener('focus', onChange)
    window.removeEventListener('blur', onChange)
  }
}

/**
 * Tells the chat's host that you are looking at it, so the avatar holds messages that would
 * interrupt you. Reports while `viewed` and the window is in front, repeats before the host's
 * report expires, and withdraws it when you stop.
 */
export function useReportAgentFocus({
  target,
  sessionId,
  viewed
}: {
  target: RuntimeClientTarget
  sessionId: string
  viewed: boolean
}): void {
  const foreground = useSyncExternalStore(
    subscribeWindowForeground,
    isQuirkyWindowForegroundFocused,
    () => true
  )
  const focused = viewed && foreground
  useEffect(() => {
    if (!focused) {
      return undefined
    }
    const key = hostKey(target)
    const report = (): void => {
      reportedSessionByHost.set(key, sessionId)
      sendFocus(target, { kind: 'chat', sessionId })
    }
    report()
    const timer = setInterval(report, REPORT_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      if (reportedSessionByHost.get(key) === sessionId) {
        reportedSessionByHost.delete(key)
        sendFocus(target, null)
      }
    }
  }, [focused, sessionId, target])
}
