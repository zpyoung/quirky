import type {
  RuntimeClientEvent,
  RuntimeClientEventStreamMessage
} from '../../../shared/runtime-client-events'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import { isRuntimeSubscriptionReplayResponse } from '../../../shared/runtime-subscription-replay'
import { admitSshConnectionState } from '../../../shared/ssh-retained-payload-admission'
import { getRuntimeEnvironmentRevision } from './runtime-environment-revision'
import { subscribeRuntimeEnvironment } from './runtime-environment-pairing-refresh'
import { answerBrowserClientHostRequest } from './browser-client-host-request-answer'

export type RuntimeClientEventSubscription = {
  unsubscribe: () => void
}

const hostSettingsListeners = new Map<string, Set<() => void>>()

export function invalidateRuntimeHostSettings(environmentId: string): void {
  for (const listener of hostSettingsListeners.get(environmentId) ?? []) {
    listener()
  }
}

export function onRuntimeHostSettingsInvalidated(
  environmentId: string,
  listener: () => void
): () => void {
  const listeners = hostSettingsListeners.get(environmentId) ?? new Set()
  hostSettingsListeners.set(environmentId, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      hostSettingsListeners.delete(environmentId)
    }
  }
}

export async function subscribeRuntimeClientEvents(
  environmentId: string,
  onEvent: (event: RuntimeClientEvent) => void,
  onError: (error: unknown) => void = console.warn,
  // Why: client events emitted while the shared-control transport was down are
  // lost, not queued. The replay tag on the first post-reconnect response is
  // the renderer's only signal that mirrored event-derived state (e.g. the
  // per-environment SSH bucket) may have missed transitions and must resync.
  onReplayedAfterReconnect?: () => void,
  {
    hostsBrowserPages = false,
    onClose,
    onReady
  }: { hostsBrowserPages?: boolean; onClose?: () => void; onReady?: () => void } = {}
): Promise<RuntimeClientEventSubscription> {
  const handle = await subscribeRuntimeEnvironment(
    {
      selector: environmentId,
      method: 'runtime.clientEvents.subscribe',
      ...(hostsBrowserPages ? { params: { browserHostRequests: true } } : {}),
      timeoutMs: 15_000,
      expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(environmentId)
    },
    {
      onResponse: (response) => {
        handleRuntimeClientEventResponse(
          environmentId,
          response,
          onEvent,
          onError,
          onReplayedAfterReconnect,
          hostsBrowserPages,
          onReady
        )
      },
      onError,
      onClose
    }
  )
  return { unsubscribe: handle.unsubscribe }
}

function handleRuntimeClientEventResponse(
  environmentId: string,
  response: RuntimeRpcResponse<unknown>,
  onEvent: (event: RuntimeClientEvent) => void,
  onError: (error: unknown) => void,
  onReplayedAfterReconnect: (() => void) | undefined,
  hostsBrowserPages: boolean,
  onReady: (() => void) | undefined
): void {
  if (response.ok === false) {
    onError(response.error)
    return
  }
  if (isRuntimeSubscriptionReplayResponse(response)) {
    onReplayedAfterReconnect?.()
  }
  const message = response.result as RuntimeClientEventStreamMessage
  if (message.type === 'ready') {
    onReady?.()
    for (const sshState of message.snapshot?.sshStates ?? []) {
      const state = admitSshConnectionState(sshState.state, sshState.targetId)
      if (state) {
        onEvent({ type: 'sshStateChanged', targetId: sshState.targetId, state })
      } else {
        onError(new Error('Invalid retained SSH connection state'))
      }
    }
    return
  }
  if (message.type === 'end') {
    return
  }
  if (message.type === 'hostOwnedSettingsChanged') {
    onEvent({ type: 'hostOwnedSettingsChanged' })
    return
  }
  if (message.type === 'browserHostRequested') {
    if (
      hostsBrowserPages &&
      typeof message.requestId === 'string' &&
      message.requestId.length <= 256
    ) {
      void answerBrowserClientHostRequest(environmentId, message.requestId)
    }
    return
  }
  if (message.type === 'sshStateChanged') {
    const state = admitSshConnectionState(message.state, message.targetId)
    if (state) {
      onEvent({ type: 'sshStateChanged', targetId: message.targetId, state })
    } else {
      onError(new Error('Invalid retained SSH connection state'))
    }
    return
  }
  if (isRuntimeClientEvent(message)) {
    onEvent(message)
  }
}

function isRuntimeClientEvent(
  message: RuntimeClientEventStreamMessage
): message is RuntimeClientEvent {
  return (
    message.type === 'reposChanged' ||
    message.type === 'worktreesChanged' ||
    message.type === 'nativeChatLaunchDraftResolved' ||
    message.type === 'terminalSideEffects' ||
    message.type === 'sshStateChanged' ||
    message.type === 'automationsChanged' ||
    message.type === 'issuesChanged' ||
    message.type === 'mcpServersChanged' ||
    message.type === 'browserProfilesChanged' ||
    message.type === 'linearLinkedIssueUpdated' ||
    message.type === 'activateWorktree' ||
    message.type === 'worktreeTerminalSleepState' ||
    message.type === 'workspaceViewChanged' ||
    message.type === 'workspaceCleanupRunFinished'
  )
}
