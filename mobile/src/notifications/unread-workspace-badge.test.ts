import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { useMobileHomeData } from '../home/use-mobile-home-data'
import { worktreeArchiveWrite } from '../host-screen/host-screen-operations'
import { worktreeUnreadWrite } from '../host-screen/workspace-row-operations'
import { RpcClientProvider } from '../transport/client-context'
import { useForgetHostClient } from '../transport/host-client-hooks'
import { openHostLogicalClient } from '../transport/host-logical-client'
import { removeHostAndCloseClient } from '../transport/host-removal-lifecycle'
import { loadHostCatalog, savePairedHost } from '../transport/host-store'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, HostCatalogEntry, RpcResponse } from '../transport/types'
import type { Worktree } from '../worktree/workspace-list-types'
import type { HostWorktreeInfo } from '../worktree/home-worktree-info'

type HomeFocusEffect = () => void | (() => void)
const routeFocus = vi.hoisted((): { effect?: HomeFocusEffect } => ({}))

const native = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  keychain: new Map<string, string>(),
  appStateListeners: new Set<(state: 'active' | 'background') => void>(),
  badge: vi.fn<(count: number) => Promise<boolean>>(),
  router: { replace: vi.fn() }
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    addEventListener: (_: string, listener: (state: 'active' | 'background') => void) => {
      native.appStateListeners.add(listener)
      return { remove: () => native.appStateListeners.delete(listener) }
    }
  }
}))
vi.mock('expo-notifications', () => ({ setBadgeCountAsync: native.badge }))
vi.mock('./unread-workspace-badge', () => import('./unread-workspace-badge.ios'))
vi.mock('expo-router', () => ({
  useRouter: () => native.router,
  useFocusEffect: (effect: HomeFocusEffect) => {
    routeFocus.effect = effect
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => native.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void native.storage.set(key, value),
    removeItem: async (key: string) => void native.storage.delete(key)
  }
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'test-option',
  getItemAsync: async (key: string) => native.keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void native.keychain.set(key, value),
  deleteItemAsync: async (key: string) => void native.keychain.delete(key)
}))
vi.mock('../transport/host-logical-client', () => ({ openHostLogicalClient: vi.fn() }))
vi.mock('../transport/runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../transport/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('../transport/connection-log-background-flush', () => ({
  subscribeConnectionLogBackgroundFlush: () => () => {}
}))
vi.mock('./mobile-notifications', () => ({ subscribeToDesktopNotifications: () => () => {} }))
vi.mock('./push-registration', () => ({
  attachPushRegistration: () => () => {},
  unregisterPushForRemovedHost: async () => () => {}
}))
vi.mock('../onboarding/mobile-onboarding-plan', () => ({
  loadMobileOnboardingSteps: async () => []
}))
vi.mock('../components/AccountUsage', () => ({ decodeAccountsSnapshot: vi.fn() }))
vi.mock('../device-store/device-store', () => ({ wipeHostStore: async () => {} }))
vi.mock('../mobile-web-shell/removed-host-shell-cache', () => ({
  deleteHostPageCache: async () => {},
  forgetHostUpdateFailures: async () => {}
}))

const updateWorkspace = z.object({
  worktree: z.string(),
  isUnread: z.boolean().optional(),
  isArchived: z.boolean().optional()
})

function fixtureOwner(unreadCount: number) {
  const rows = Array.from({ length: unreadCount }, (_, index): Worktree => ({
    worktreeId: `wt-${index}`,
    path: `/fixture/wt-${index}`,
    repoId: 'repo',
    repo: 'Fixture',
    branch: `branch-${index}`,
    displayName: `Workspace ${index}`,
    unread: true,
    isPinned: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    linkedPR: null,
    status: 'inactive'
  }))
  const listeners = new Set<(state: ConnectionState) => void>()
  let state: ConnectionState = 'connected'
  const close = vi.fn(() => void listeners.clear())
  const client: RpcClient = {
    async sendRequest(method, params): Promise<RpcResponse> {
      if (state === 'connected') {
        if (method === 'worktree.ps') {
          return { id: method, ok: true, result: { worktrees: rows.map((row) => ({ ...row })) } }
        }
        if (method === 'worktree.set') {
          const { worktree, isUnread, isArchived } = updateWorkspace.parse(params)
          const row = rows.find(({ worktreeId }) => worktree === `id:${worktreeId}`)
          if (row) {
            if (isUnread !== undefined) {
              row.unread = isUnread
            }
            if (isArchived !== undefined) {
              row.isArchived = isArchived
            }
            return { id: method, ok: true, result: { worktree: { id: row.worktreeId } } }
          }
        }
      }
      return {
        id: method,
        ok: false,
        error: { code: 'unavailable', message: 'Fixture RPC unavailable' }
      }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notifyForeground: () => {},
    close
  }
  return {
    client,
    close,
    changeState(next: ConnectionState) {
      state = next
      for (const listener of listeners) {
        listener(next)
      }
    },
    markReadOnOwner(index: number) {
      rows[index].unread = false
    }
  }
}

async function markRead(client: RpcClient, index: number): Promise<void> {
  worktreeUnreadWrite.interpret(
    await worktreeUnreadWrite.request(client, { worktree: `id:wt-${index}`, isUnread: false })
  )
}

async function archive(client: RpcClient, index: number): Promise<void> {
  worktreeArchiveWrite.interpret(
    await worktreeArchiveWrite.request(client, { worktree: `id:wt-${index}`, isArchived: true })
  )
}

it('writes the current unread sum for paired owners to the iOS badge boundary', async () => {
  const owners = { 'fixture-a': fixtureOwner(3), 'fixture-b': fixtureOwner(5) }
  const { 'fixture-a': a, 'fixture-b': b } = owners
  const badge = native.badge.mockResolvedValue(true)
  for (const id of Object.keys(owners)) {
    await savePairedHost({
      id,
      name: id,
      endpoint: 'ws://127.0.0.1:1',
      publicKeyB64: `fixture-key-${id}`,
      deviceToken: `fixture-token-${id}`,
      lastConnected: 0
    })
  }
  vi.mocked(openHostLogicalClient).mockImplementation((profile) => {
    if (profile.id !== 'fixture-a' && profile.id !== 'fixture-b') {
      throw new Error(`Unexpected fixture host: ${profile.id}`)
    }
    return owners[profile.id].client
  })

  let home:
    | {
        worktreeInfo: Record<string, HostWorktreeInfo>
        hostCatalog: HostCatalogEntry[]
        setHostCatalog: (catalog: HostCatalogEntry[]) => void
      }
    | undefined
  let forgetClient: ((hostId: string) => void) | undefined
  let stopFocus: (() => void) | undefined
  let renderer: ReactTestRenderer | undefined
  function Probe(): null {
    home = useMobileHomeData()
    forgetClient = useForgetHostClient()
    return null
  }
  const focusHome = () =>
    act(async () => {
      stopFocus?.()
      stopFocus = routeFocus.effect?.() ?? undefined
    })
  const foreground = () =>
    act(async () => {
      for (const state of ['background', 'active'] as const) {
        for (const listener of native.appStateListeners) {
          listener(state)
        }
      }
    })
  const expectCounts = (countA: number, countB: number, badgeCount: number) => {
    expect(home?.worktreeInfo['fixture-a']?.unreadCount).toBe(countA)
    expect(home?.worktreeInfo['fixture-b']?.unreadCount).toBe(countB)
    expect(badge).toHaveBeenLastCalledWith(badgeCount)
  }

  try {
    await act(async () => {
      renderer = create(createElement(RpcClientProvider, null, createElement(Probe)))
    })
    await focusHome()
    expectCounts(3, 5, 8)

    badge.mockClear().mockResolvedValue(false)
    await foreground()
    expect(badge.mock.calls).toEqual([[8]])
    await markRead(a.client, 0)
    await focusHome()
    expectCounts(2, 5, 7)
    await expect(badge.mock.results.at(-1)?.value).resolves.toBe(false)

    badge.mockClear().mockResolvedValue(true)
    await foreground()
    expect(badge.mock.calls).toEqual([[7]])

    await archive(b.client, 0)
    await focusHome()
    expectCounts(2, 4, 6)
    await markRead(b.client, 1)
    await focusHome()
    expectCounts(2, 3, 5)
    await archive(a.client, 1)
    await focusHome()
    expectCounts(1, 3, 4)

    badge.mockClear()
    await act(async () => b.changeState('reconnecting'))
    b.markReadOnOwner(2)
    await foreground()
    expect(badge.mock.calls).toEqual([[4]])
    badge.mockClear()
    await act(async () => b.changeState('connected'))
    expectCounts(1, 2, 3)
    expect(badge.mock.calls).toEqual([[3]])

    await act(async () => {
      if (!home || !forgetClient) {
        throw new Error('Home did not mount')
      }
      await removeHostAndCloseClient('fixture-b', forgetClient)
      home.setHostCatalog(await loadHostCatalog())
    })
    expect(home?.hostCatalog.map(({ id }) => id)).toEqual(['fixture-a'])
    expect(badge).toHaveBeenLastCalledWith(1)
    expect(b.close).toHaveBeenCalledOnce()
    expect(a.close).not.toHaveBeenCalled()

    await markRead(a.client, 2)
    await focusHome()
    expect(badge).toHaveBeenLastCalledWith(0)
  } finally {
    stopFocus?.()
    await act(async () => renderer?.unmount())
  }
})
