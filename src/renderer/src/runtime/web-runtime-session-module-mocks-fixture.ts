import { afterEach, beforeEach, vi } from 'vitest'
import type { Mock } from 'vitest'
import type * as TrackingDecisions from './web-session-tabs-sync/tracking-decisions'
import {
  BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { createWebRuntimeSessionBrowserTab } from './web-runtime-browser-creation'
import { resetWebSessionCloseIntentForTests } from './web-session-close-intent'
import {
  ENVIRONMENT_ID,
  WORKTREE_ID,
  makeSnapshot,
  resetBrowserTabCreateEnvironment,
  resetTerminalCreateEnvironment,
  stubBrowserTabCreateEnvironment,
  stubTerminalCreateEnvironment,
  type WebRuntimeSessionMocks
} from './web-runtime-session-test-harness'

// Import this before any module under test so these registrations win.
type SessionMocks = Record<
  | keyof WebRuntimeSessionMocks
  | 'getWebSessionTabsTrackingGeneration'
  | 'acceptReplayedWebSessionTabsSnapshot'
  | 'resolveHostSessionGroupIdForWebSessionTab'
  | 'trackTerminalPaneSplit'
  | 'seedNativeChatLaunchDraftForAgentTab',
  Mock
>

const mocks = vi.hoisted((): SessionMocks => ({
  getState: vi.fn(),
  setState: vi.fn(),
  subscribe: vi.fn(),
  setActiveWorktree: vi.fn(),
  createBrowserTab: vi.fn(),
  closeEmptyGroup: vi.fn(),
  moveUnifiedTabToGroup: vi.fn(),
  setRemoteBrowserPageHandle: vi.fn(),
  focusBrowserTabInWorktree: vi.fn(),
  applyWebSessionTabsSnapshot: vi.fn(),
  decideWebSessionTabsSnapshot: vi.fn(() => ({ apply: true, settlesHostMirror: true })),
  getWebSessionTabsTrackingGeneration: vi.fn(() => 0),
  acceptReplayedWebSessionTabsSnapshot: vi.fn(),
  resolveHostSessionTabIdForWebSessionTab: vi.fn(),
  resolveHostSessionGroupIdForWebSessionTab: vi.fn(
    (_args: { tabId: string }): string | null => null
  ),
  trackTerminalPaneSplit: vi.fn(),
  deliverLaunchPromptToAgentTab: vi.fn(),
  seedNativeChatLaunchDraftForAgentTab: vi.fn(),
  hasMaterializedWebRuntimeBrowserPage: vi.fn()
}))

vi.mock('../store', () => ({
  useAppStore: { getState: mocks.getState, setState: mocks.setState, subscribe: mocks.subscribe }
}))
vi.mock('./web-session-tabs-sync/tracking-lifecycle', () => ({
  acceptReplayedWebSessionTabsSnapshot: mocks.acceptReplayedWebSessionTabsSnapshot,
  getWebSessionTabsTrackingGeneration: mocks.getWebSessionTabsTrackingGeneration
}))
vi.mock('./web-session-tabs-sync/snapshot-api', () => ({
  applyWebSessionTabsSnapshot: mocks.applyWebSessionTabsSnapshot
}))
vi.mock('./web-session-tabs-sync/tracking-decisions', async (importOriginal) => ({
  ...(await importOriginal<typeof TrackingDecisions>()),
  decideWebSessionTabsSnapshot: mocks.decideWebSessionTabsSnapshot
}))
vi.mock('./web-session-tabs-sync/store-patch', () => ({
  applyWebSessionTabsStorePatch: (buildPatch: (state: unknown) => unknown) => {
    mocks.setState(buildPatch)
    // The production caller invokes the returned settle receipt.
    return () => {}
  }
}))
vi.mock('./web-session-tabs-sync/tracking-mappings', () => ({
  resolveHostSessionTabIdForWebSessionTab: mocks.resolveHostSessionTabIdForWebSessionTab,
  resolveHostSessionGroupIdForWebSessionTab: mocks.resolveHostSessionGroupIdForWebSessionTab
}))
vi.mock('@/lib/agent-launch-prompt-delivery', () => ({
  deliverLaunchPromptToAgentTab: mocks.deliverLaunchPromptToAgentTab,
  seedNativeChatLaunchDraftForAgentTab: mocks.seedNativeChatLaunchDraftForAgentTab
}))
vi.mock('./web-runtime-browser-materialization', () => ({
  hasMaterializedWebRuntimeBrowserPage: mocks.hasMaterializedWebRuntimeBrowserPage
}))

export { mocks as sessionMocks }

export const CLIENT_HOSTING_CAPABILITIES = [
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY
]

export function useBrowserCreateEnvironment(): void {
  beforeEach(() => {
    vi.resetAllMocks()
    stubBrowserTabCreateEnvironment(mocks)
  })
  afterEach(() => {
    resetBrowserTabCreateEnvironment()
    resetWebSessionCloseIntentForTests()
  })
}

export function useTerminalCreateEnvironment(): void {
  beforeEach(() => {
    vi.resetAllMocks()
    stubTerminalCreateEnvironment(mocks)
  })
  afterEach(() => {
    resetTerminalCreateEnvironment()
    resetWebSessionCloseIntentForTests()
  })
}

/** Rewrites the runtime status the current store state reports for the given environments. */
export function advertiseCapabilities(capabilities: string[], ...environmentIds: string[]): void {
  const ids = environmentIds.length > 0 ? environmentIds : [ENVIRONMENT_ID]
  mocks.getState().runtimeStatusByEnvironmentId = new Map(
    ids.map((id) => [id, { status: { capabilities }, checkedAt: 1 }])
  )
}

export function createBrowser(
  overrides: Partial<Parameters<typeof createWebRuntimeSessionBrowserTab>[0]> = {}
): Promise<boolean> {
  return createWebRuntimeSessionBrowserTab({
    worktreeId: WORKTREE_ID,
    environmentId: ENVIRONMENT_ID,
    ...overrides
  })
}

export type RuntimeRequest = {
  selector: string
  method: string
  params: { page?: string } & Record<string, unknown>
}
export type RuntimeCallMock = Mock<(request: RuntimeRequest) => unknown>

export const rpcOk = (result: unknown = {}) => ({ id: 'rpc', ok: true, result })
export const rpcError = (code: string, message = code) => ({
  id: 'rpc',
  ok: false,
  error: { code, message }
})
export const snapshotReply = () => rpcOk(makeSnapshot())
export const pageReply = (browserPageId = 'remote-browser-page-1') => rpcOk({ browserPageId })
export const closedReply = () => rpcOk({ closed: true })

/** Answers successive calls in order, then `undefined`. */
export function queuedReplies(...replies: unknown[]): RuntimeCallMock {
  const call = vi.fn<(request: RuntimeRequest) => unknown>()
  for (const reply of replies) {
    call.mockResolvedValueOnce(reply)
  }
  return call
}

/** Answers by RPC method; unlisted methods get an empty session snapshot. */
export function repliesByMethod(
  handlers: Record<string, (request: RuntimeRequest) => unknown>
): RuntimeCallMock {
  return vi.fn(async (request: RuntimeRequest) =>
    (handlers[request.method] ?? snapshotReply)(request)
  )
}

export function calledMethods(call: RuntimeCallMock): string[] {
  return call.mock.calls.map(([request]) => request.method)
}

/** The exact envelope a session RPC is sent in. */
export function sessionRequest(method: string, params: Record<string, unknown>) {
  return { selector: ENVIRONMENT_ID, method, params, timeoutMs: 15_000 }
}

export function deferredReply(): {
  promise: Promise<unknown>
  resolve: (reply: unknown) => void
  reject: (error: Error) => void
} {
  let resolve!: (reply: unknown) => void
  let reject!: (error: Error) => void
  const promise = new Promise<unknown>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}
