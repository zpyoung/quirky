import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  readAgentSessionRosterRevision
} from '../../../shared/agent-session-agent-availability'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  PLUGIN_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY
} from '../../../shared/structured-agent-session-surface-capabilities'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'

/** Whether a host's agent list can change while it runs, and says when it does. */
export function hostAnnouncesRosterChanges(
  capabilities: readonly string[] | null | undefined
): boolean {
  return (
    capabilities?.includes(PLUGIN_AGENTS_RUNTIME_CAPABILITY) === true &&
    capabilities.includes(STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY)
  )
}

/**
 * Reports each roster revision a host publishes until the returned stop is called. `onLost` says the
 * stream ended on its own, so the caller can open another.
 */
export function watchHostRosterRevision(
  target: RuntimeClientTarget,
  onRevision: (revision: number) => void,
  onLost: () => void
): () => void {
  let stopped = false
  let unsubscribe: (() => void) | undefined
  const stop = (): void => {
    stopped = true
    unsubscribe?.()
  }
  const lose = (): void => {
    if (!stopped) {
      stop()
      onLost()
    }
  }
  void subscribeRuntimeRpc(
    target,
    AGENT_SESSION_AVAILABILITY_METHOD,
    {},
    {
      onEvent: (frame) => {
        const revision = stopped ? undefined : readAgentSessionRosterRevision(frame)
        if (revision !== undefined) {
          onRevision(revision)
        }
      },
      onError: lose,
      onClose: lose
    }
  ).then((handle) => {
    if (stopped) {
      handle.unsubscribe()
    } else {
      unsubscribe = handle.unsubscribe
    }
  }, lose)
  return stop
}
