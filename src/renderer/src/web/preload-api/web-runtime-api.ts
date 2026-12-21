import type { PreloadApi } from '../../../../preload/api-types'
import type { RuntimeSyncWindowGraph } from '../../../../shared/runtime-types'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { callAbortableRuntimeEnvironment } from '../../runtime/abortable-runtime-environment-call'
import { callRuntimeEnvelope, getRemoteRuntimeStatus } from './web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironment,
  updateEnvironmentFromResponse
} from './web-runtime-session'
import { noopUnsubscribe } from './web-storage'

const cancellableCalls = new Map<string, AbortController>()

// methods that outlast the bridge's default deadline
const SLOW_METHOD_TIMEOUTS_MS: Partial<Record<string, number>> = {
  'skills.previewDelete': 60_000,
  'skills.delete': 5 * 60_000
}

// Why: the browser hosts no projects; the server's catalog arrives through its environment, and
// answering "this computer" with it too would list every row twice.
const EMPTY_LOCAL_CATALOGS: Partial<Record<string, unknown>> = {
  'projectGroup.list': { groups: [] },
  'folderWorkspace.list': { folderWorkspaces: [] }
}

/** Over the subscription bridge, so a cancel stops the server's work and not only the wait for it. */
async function callCancellable(
  callId: string,
  method: string,
  params: unknown
): Promise<RuntimeRpcResponse<unknown>> {
  const environment = requireActiveEnvironment()
  const controller = new AbortController()
  cancellableCalls.set(callId, controller)
  try {
    const response = await callAbortableRuntimeEnvironment(
      environment.id,
      method,
      params,
      // The bridge has no deadline of its own.
      30_000,
      controller.signal
    )
    updateEnvironmentFromResponse(environment, response)
    return response
  } finally {
    cancellableCalls.delete(callId)
  }
}

export function createWebRuntimeApi(): NonNullable<Partial<PreloadApi>['runtime']> {
  return {
    syncWindowGraph: async (_graph: RuntimeSyncWindowGraph) => getRemoteRuntimeStatus(),
    getStatus: () => getRemoteRuntimeStatus(),
    call: ({ method, params, callId }) => {
      const empty = EMPTY_LOCAL_CATALOGS[method]
      if (empty) {
        const _meta = { runtimeId: 'web-client' }
        return Promise.resolve({ id: method, ok: true as const, result: empty, _meta })
      }
      return callId
        ? callCancellable(callId, method, params)
        : callRuntimeEnvelope(method, params, SLOW_METHOD_TIMEOUTS_MS[method])
    },
    cancelCall: (callId) => cancellableCalls.get(callId)?.abort(),
    subscribe: async ({ method, params }, callback) => {
      const environment = requireActiveEnvironment()
      const subscription = await getClientForEnvironment(environment).subscribe(method, params, {
        onResponse: callback
      })
      if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
        subscription.unsubscribe()
        throw new Error('runtime_manually_disconnected')
      }
      return subscription
    },
    getTerminalFitOverrides: () => Promise.resolve([]),
    getTerminalDrivers: () => Promise.resolve([]),
    getBrowserDrivers: () => Promise.resolve([]),
    // Why: the web client never hosts a guest webview, so it has nothing to keep paintable.
    getBrowserRemoteViewerPages: () => Promise.resolve([]),
    // Why: client-hosted rows describe pages a paired desktop renders for a host; the web client
    // is never that host.
    getClientHostedBrowserRows: () => Promise.resolve([]),
    restoreTerminalFit: () => Promise.resolve({ restored: false }),
    reclaimBrowserForDesktop: () => Promise.resolve({ reclaimed: false }),
    onTerminalFitOverrideChanged: () => noopUnsubscribe,
    onTerminalDriverChanged: () => noopUnsubscribe,
    onNativeChatLaunchDraftResolved: () => noopUnsubscribe,
    onBrowserDriverChanged: () => noopUnsubscribe,
    onBrowserRemoteViewersChanged: () => noopUnsubscribe,
    onClientHostedBrowserRowsChanged: () => noopUnsubscribe,
    // A web client builds its own view and never reads the host's sidebar feed.
    onSidebarInputsChanged: () => noopUnsubscribe
  }
}
