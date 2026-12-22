import { act } from 'react'
import { vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import type { RpcClient } from '../transport/rpc-client'
import type { MobileSessionTab } from './mobile-session-route-types'
import type { PendingSessionSelection } from './pending-session-selection'
import { useMobileSessionTerminalCreateActions } from './use-mobile-session-terminal-create-actions'

type Actions = ReturnType<typeof useMobileSessionTerminalCreateActions>
type PlacementTab = { id: string; parentTabId?: string }

function mutableRef<T>(current: T): { current: T } {
  return { current }
}

export function terminalCreateScope<Client extends RpcClient>(
  client: Client,
  hostCapabilities: string[] = []
) {
  return {
    nativeChatController: { setTabView: vi.fn() },
    hostId: 'host-1',
    worktreeId: 'workspace-1',
    client,
    hostCapabilities,
    connState: 'connected',
    setTerminals: vi.fn(),
    terminalsRef: { current: [] },
    setSessionTabs: vi.fn<(updater: (previous: PlacementTab[]) => PlacementTab[]) => void>(),
    sessionTabsRef: mutableRef<MobileSessionTab[]>([]),
    defaultTerminalHandlesToLiveInput: vi.fn(),
    setActiveHandle: vi.fn(),
    activeSessionTabId: 'existing-tab',
    activeSessionTabIdRef: mutableRef<string | null>('existing-tab'),
    setActiveSessionTabId: vi.fn(),
    setCreating: vi.fn(),
    creatingTerminalRef: mutableRef<string | null>(null),
    creatingBrowser: false,
    creatingMarkdown: false,
    setCreateError: vi.fn(),
    deviceTokenRef: { current: null },
    initializedHandlesRef: { current: new Set<string>() },
    activeHandleRef: mutableRef<string | null>('existing-terminal'),
    activeSessionTabTypeRef: { current: 'terminal' },
    pendingSelectionRef: mutableRef<PendingSessionSelection | null>(null),
    scheduleDelayedAction: vi.fn(),
    showToast: vi.fn(),
    unsubscribeTerminal: vi.fn(),
    subscribeToTerminal: vi.fn(),
    fetchSessionTabs: vi.fn(async () => {})
  }
}

export type TerminalCreateScope = ReturnType<typeof terminalCreateScope>

export function mountTerminalCreate(scope: TerminalCreateScope) {
  return mountHookAsync(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope carries every member handleCreateTerminal reads; a missing one throws on use.
    () => useMobileSessionTerminalCreateActions(scope as never),
    undefined
  )
}

export async function createTerminal(
  scope: TerminalCreateScope,
  ...args: Parameters<Actions['handleCreateTerminal']>
) {
  const hook = await mountTerminalCreate(scope)
  let outcome: Awaited<ReturnType<Actions['handleCreateTerminal']>>
  await act(async () => {
    outcome = await hook.current.handleCreateTerminal(...args)
  })
  return outcome
}
