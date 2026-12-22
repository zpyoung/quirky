import { getDefaultSettings } from '../../../../shared/constants'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '../../runtime/runtime-compatibility-test-fixture'
import { RuntimeRpcCallError } from '../../runtime/runtime-rpc-result'
import { clearRuntimeCompatibilityCacheForTests } from '../../runtime/runtime-rpc-client'
import { shutdownBufferCaptures } from '@/components/terminal-pane/shutdown-buffer-captures'
import type { AgentStatusState } from '../../../../shared/agent-status-types'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import type { AppState } from '../types'
import { ptyDispatcherMocks } from './store-pty-dispatcher-mock-fixture'
import {
  applySleepRuntimeRpcDefault,
  type StoreCascadesMockApi
} from './store-cascades-test-harness'
import { createTestStore, makeRuntimeOwnedWorktree, makeTab, seedStore } from './store-test-helpers'
import { WT1, worktreeAt } from './store-workspace-scenario-fixture'

export const LEAF = '11111111-1111-4111-8111-111111111111'
export const SIBLING_LEAF = '22222222-2222-4222-8222-222222222222'
export const PANE_KEY = `tab-1:${LEAF}`
export const SIBLING_PANE_KEY = `tab-1:${SIBLING_LEAF}`

type TestStore = ReturnType<typeof createTestStore>

export function resetSleepDoubles(mockApi: StoreCascadesMockApi): void {
  clearRuntimeCompatibilityCacheForTests()
  mockApi.pty.kill.mockResolvedValue(undefined)
  ptyDispatcherMocks.unregisterPtyDataHandlers.mockReturnValue([])
  applySleepRuntimeRpcDefault(mockApi)
  shutdownBufferCaptures.clear()
}

export function rpcOk(result: unknown, runtimeId = 'remote-runtime') {
  return { id: 'rpc', ok: true, result, _meta: { runtimeId } }
}

export function rpcRefusal(code: string, message: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: 'rpc',
    ok: false,
    error: { code, message },
    _meta: { runtimeId: 'old-runtime' }
  })
}

type RpcArgs = { method: string; timeoutMs?: number }

/** Compat probes pass through; every other call is answered by `reply`, `{}` when it returns undefined. */
export function answerRuntimeRpc(
  mockApi: StoreCascadesMockApi,
  reply: (args: RpcArgs) => unknown
): void {
  mockApi.runtimeEnvironments.call.mockImplementation(async (args: RpcArgs) => {
    const compatible = createCompatibleRuntimeStatusResponseIfNeeded(args)
    if (compatible) {
      return compatible
    }
    const result = await reply(args)
    return rpcOk(result === undefined ? {} : result)
  })
}

export function leafLayout(ptyId: string | undefined): TerminalLayoutSnapshot {
  return {
    root: { type: 'leaf', leafId: LEAF },
    activeLeafId: LEAF,
    expandedLeafId: null,
    ptyIdsByLeafId: ptyId ? { [LEAF]: ptyId } : {}
  }
}

export type SleepSeed = {
  ptyIds?: string[]
  tab?: Partial<ReturnType<typeof makeTab>>
  layout?: TerminalLayoutSnapshot
  /** Publish the workspace as owned by this runtime environment. */
  runtime?: string
  state?: Partial<AppState>
}

/** One workspace holding terminal `tab-1`, bound to `ptyIds`. */
export function seedSleepStore({
  ptyIds = ['pty-1'],
  tab,
  layout,
  runtime,
  state
}: SleepSeed = {}): TestStore {
  const store = createTestStore()
  seedStore(store, {
    ...(runtime
      ? { settings: { ...getDefaultSettings('/tmp'), activeRuntimeEnvironmentId: runtime } }
      : {}),
    worktreesByRepo: {
      repo1: [
        runtime
          ? makeRuntimeOwnedWorktree({ id: WT1, repoId: 'repo1', path: '/path/wt1' })
          : worktreeAt(WT1)
      ]
    },
    tabsByWorktree: { [WT1]: [makeTab({ id: 'tab-1', worktreeId: WT1, ...tab })] },
    ptyIdsByTabId: { 'tab-1': ptyIds },
    ...(layout ? { terminalLayoutsByTabId: { 'tab-1': layout } } : {}),
    ...state
  })
  return store
}

type AgentSeed = {
  state: AgentStatusState
  prompt: string
  agentType?: 'codex' | 'claude'
  title?: string
  at?: number
  startedAt?: number
  session?: string
  interrupted?: boolean
  lastAssistantMessage?: string
}

/** Report a live agent row for a pane of `tab-1`, with its provider session when given. */
export function reportAgent(
  store: TestStore,
  paneKey: string,
  { title, at = 1000, startedAt = at, session, agentType = 'codex', ...status }: AgentSeed
): void {
  store
    .getState()
    .setAgentStatus(
      paneKey,
      { agentType, ...status },
      title ?? (agentType === 'codex' ? 'Codex' : 'Claude'),
      { updatedAt: at, stateStartedAt: startedAt },
      { tabId: 'tab-1', worktreeId: WT1 },
      session ? { providerSession: { key: 'session_id', id: session } } : undefined
    )
}

export function retainedRow(
  paneKey: string,
  at: number,
  prompt: string,
  overrides: {
    worktreeId?: string
    title?: string
    agentType?: 'codex' | 'claude'
    session?: string
  } = {}
) {
  const { worktreeId = WT1, title = 'Codex', agentType = 'codex', session } = overrides
  return {
    entry: {
      paneKey,
      state: 'done' as const,
      stateStartedAt: at,
      updatedAt: at,
      stateHistory: [],
      prompt,
      agentType,
      ...(session ? { providerSession: { key: 'session_id' as const, id: session } } : {})
    },
    worktreeId,
    tab: makeTab({ id: paneKey.split(':')[0], worktreeId, title }),
    agentType,
    startedAt: at
  }
}

export function liveResumeAnchor(session: string, agent: 'codex' | 'claude' = 'codex') {
  return { origin: 'live', agent, providerSession: { key: 'session_id', id: session } }
}
