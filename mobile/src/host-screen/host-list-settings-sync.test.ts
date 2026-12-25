import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const phoneStore = vi.hoisted(() => ({ values: new Map<string, string>(), refuse: false }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => phoneStore.values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      if (phoneStore.refuse) {
        throw new Error('storage full')
      }
      phoneStore.values.set(key, value)
    },
    removeItem: async (key: string) => {
      phoneStore.values.delete(key)
    }
  }
}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../cache/worktree-cache', () => ({
  getCachedWorktrees: () => null,
  setCachedWorktrees: () => {}
}))
vi.mock('../storage/preferences', () => ({
  loadPinnedIds: async () => new Set(),
  savePinnedIds: async () => {}
}))
vi.mock('../transport/host-store', () => ({
  loadHosts: async () => [],
  updateLastConnected: async () => {}
}))
vi.mock('../worktree/host-worktree-refresh', () => ({ startHostWorktreeRefresh: () => () => {} }))
vi.mock('../transport/use-worktree-resync', () => ({
  useWorktreeResync: () => ({ refreshing: false, onRefresh: async () => {} })
}))

import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../src/shared/worktree-runtime-capabilities'
import type { RpcClient } from '../transport/rpc-client'
import { mountHookAsync, mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk as reply } from '../test-support/rpc-test-client'
import { FakeSession } from '../transport/rpc-session-test-fake'
import type { RpcResponse } from '../transport/types'
import { useHostScreenIdentity } from './use-host-screen-identity'
import { useHostViewSettings } from './use-host-view-settings'
import { INITIAL_MOBILE_VIEW, type MobileViewState } from '../worktree/workspace-view-settings'

const noop = () => {}

type ClientRef = { current: RpcClient | null }

function screenState(clientRef: ClientRef, applied: boolean[]) {
  const viewRef = { current: INITIAL_MOBILE_VIEW }
  return {
    clientRef,
    viewRef,
    repoMetadataFetchedAtRef: { current: 0 },
    setView: (view: MobileViewState) => {
      viewRef.current = view
    },
    setShowPinnedInGroups: (show: boolean) => applied.push(show),
    ...Object.fromEntries(
      [
        'setCatalogError',
        'setDesktopRepos',
        'setError',
        'setHostLabelById',
        'setHostHealthById',
        'setHostName',
        'setHostPlatform',
        'setHostStoredDescriptor',
        'setLastKnownWorktrees',
        'setPinnedIds',
        'setRepoHostIdByRepoId',
        'setServedProjectSections',
        'setWorktrees',
        'setWorktreesLoaded'
      ].map((setter) => [setter, noop])
    )
  }
}

type Actions = ReturnType<typeof useHostViewSettings>

function mountViewSettings(
  client: FakeSession,
  state: ReturnType<typeof screenState>,
  hostCapabilities?: string[]
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view sync reads only the refs and setters screenState provides.
  const hostState = state as unknown as Parameters<typeof useHostViewSettings>[0]['state']
  return mountHookAsync(
    () =>
      useHostViewSettings({
        client,
        connState: 'connected',
        state: hostState,
        hostCapabilities
      }),
    undefined
  )
}

// One view sync: ui.get and settings.get go out together; `failing` rejects one of them.
async function syncWith(
  settings: unknown,
  options: {
    failing?: 'ui.get' | 'settings.get'
    onSent?: (clientRef: ClientRef, actions: Actions) => void
  } = {}
): Promise<{ applied: boolean[]; view: MobileViewState; methods: string[] }> {
  const client = new FakeSession('connected')
  const clientRef: ClientRef = { current: client }
  let hook: { readonly current: Actions } | null = null
  client.sendRequest.mockImplementation(async (method: string) => {
    if (method === options.failing) {
      throw new Error('transport closed')
    }
    if (method === 'ui.set') {
      return reply(null)
    }
    options.onSent?.(clientRef, hook!.current)
    return method === 'settings.get' ? reply({ settings }) : reply({ ui: { groupBy: 'none' } })
  })
  const applied: boolean[] = []
  const state = screenState(clientRef, applied)
  hook = await mountViewSettings(client, state)
  await act(async () => {
    await hook!.current.syncViewSettingsFromDesktop()
  })
  return {
    applied,
    view: state.viewRef.current,
    methods: client.sendRequest.mock.calls
      .map(([method]) => String(method))
      .filter((method) => method !== 'ui.set')
      .sort()
  }
}

const ALL_ON = {
  showPinnedWorktreesInGroups: true,
  compactWorktreeCards: true,
  experimentalNewWorktreeCardStyle: true
}

describe('the host list mirrors the desktop list settings', () => {
  it('reads them with one settings.get beside ui.get, absent reading as off', async () => {
    const on = await syncWith(ALL_ON)
    expect(on.methods).toEqual(['settings.get', 'ui.get'])
    expect(on.applied).toEqual([true])
    expect(on.view).toMatchObject({
      groupBy: 'none',
      compactWorktreeCards: true,
      newCardStyle: true
    })
    const off = await syncWith({})
    expect(off.applied).toEqual([false])
    expect(off.view).toMatchObject({ compactWorktreeCards: false, newCardStyle: false })
  })

  it('drops a reply that lands after the screen moved to another client', async () => {
    const moveOn = (clientRef: ClientRef) => {
      clientRef.current = new FakeSession('connected')
    }
    const moved = await syncWith(ALL_ON, { onSent: moveOn })
    expect(moved.applied).toEqual([])
    expect(moved.view).toBe(INITIAL_MOBILE_VIEW)
  })

  it('applies each read on its own when the other fails', async () => {
    const noUi = await syncWith(ALL_ON, { failing: 'ui.get' })
    expect(noUi.applied).toEqual([true])
    expect(noUi.view).toMatchObject({ groupBy: 'repo', compactWorktreeCards: true })
    const noSettings = await syncWith(ALL_ON, { failing: 'settings.get' })
    expect(noSettings.applied).toEqual([])
    expect(noSettings.view).toMatchObject({ groupBy: 'none', compactWorktreeCards: false })
  })

  it('keeps a local edit made during the read, while pinned placement still applies', async () => {
    const edited = await syncWith(ALL_ON, {
      onSent: (_clientRef, actions) => actions.handleSortChange('name')
    })
    expect(edited.applied).toEqual([true])
    expect(edited.view).toMatchObject({
      sortBy: 'name',
      groupBy: 'repo',
      compactWorktreeCards: false,
      newCardStyle: false
    })
  })

  it('resets to off when the screen is reused for another host', async () => {
    const applied: boolean[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity hook reads only the refs and setters screenState provides.
    const identityState = screenState({ current: null }, applied) as unknown as Parameters<
      typeof useHostScreenIdentity
    >[0]['state']
    function Probe({ hostId }: { hostId: string }): null {
      useHostScreenIdentity({ client: null, hostId, state: identityState })
      return null
    }
    const renderer = await mountTreeAsync(createElement(Probe, { hostId: 'host-1' }))
    applied.length = 0
    await act(async () => {
      renderer.update(createElement(Probe, { hostId: 'host-2' }))
    })
    expect(applied).toEqual([false])
  })
})

describe('Card layout from the phone', () => {
  async function chooseCompact(settingsReply: RpcResponse, hostCapabilities: string[] = []) {
    const client = new FakeSession('connected')
    const clientRef: ClientRef = { current: client }
    client.sendRequest.mockImplementation(async (method: string) =>
      method === 'settings.update' ? settingsReply : reply(null)
    )
    const state = screenState(clientRef, [])
    const hook = await mountViewSettings(client, state, hostCapabilities)
    await act(async () => {
      hook.current.setCardLayout('compact')
    })
    return {
      view: state.viewRef.current,
      calls: client.sendRequest.mock.calls.map(([method, params]) => ({ method, params }))
    }
  }

  it('writes the setting first, then the matching preset once the host accepts it', async () => {
    const { view, calls } = await chooseCompact(reply({ settings: {} }), [
      WORKTREE_TAGS_RUNTIME_CAPABILITY
    ])
    expect(calls.map(({ method }) => method)).toEqual(['settings.update', 'ui.set'])
    expect(calls[1]?.params).toEqual({
      worktreeCardProperties: ['status', 'tags'],
      _worktreeCardModeDefaulted: true
    })
    expect(view).toMatchObject({
      compactWorktreeCards: true,
      worktreeCardProperties: ['status', 'tags']
    })
  })

  it('sends a host without tags support the preset minus tags', async () => {
    const { view, calls } = await chooseCompact(reply({ settings: {} }))
    expect(calls[1]?.params).toEqual({
      worktreeCardProperties: ['status'],
      _worktreeCardModeDefaulted: true
    })
    expect(view).toMatchObject({ worktreeCardProperties: ['status', 'tags'] })
  })

  it('leaves the preset and the phone alone when the host refuses the setting', async () => {
    const { view, calls } = await chooseCompact(rpcFail('refused', 'runtime_error'))
    expect(calls.map(({ method }) => method)).toEqual(['settings.update'])
    expect(view).toBe(INITIAL_MOBILE_VIEW)
  })
})

describe("this phone's own Auto card layout", () => {
  const AUTO_KEY = 'quirky:autoCardLayout'

  afterEach(() => {
    phoneStore.values.clear()
    phoneStore.refuse = false
  })

  async function mountCardLayout(view: Partial<MobileViewState> = {}) {
    const client = new FakeSession('connected')
    client.sendRequest.mockImplementation(async (method: string) =>
      reply(method === 'settings.update' ? { settings: {} } : null)
    )
    const errors: string[] = []
    const state = {
      ...screenState({ current: client }, []),
      setActionError: (note: string) => errors.push(note)
    }
    state.viewRef.current = { ...INITIAL_MOBILE_VIEW, ...view }
    const hook = await mountViewSettings(client, state)
    return {
      hook,
      errors,
      view: () => state.viewRef.current,
      methods: () => client.sendRequest.mock.calls.map(([method]) => method),
      choose: (layout: 'detailed' | 'compact' | 'auto') =>
        act(async () => {
          hook.current.setCardLayout(layout)
          await new Promise<void>((resolve) => setImmediate(() => resolve()))
        })
    }
  }

  it('is off until chosen, and choosing it writes this phone and never the host', async () => {
    const { hook, choose, methods } = await mountCardLayout()
    expect(hook.current.autoCardLayout).toBe(false)
    await choose('auto')
    expect(hook.current.autoCardLayout).toBe(true)
    expect(phoneStore.values.get(AUTO_KEY)).toBe('true')
    expect(methods()).toEqual([])
  })

  it('gives way to the shared layout already in force without resetting its properties', async () => {
    phoneStore.values.set(AUTO_KEY, 'true')
    const { hook, choose, methods, view } = await mountCardLayout({
      compactWorktreeCards: true,
      worktreeCardProperties: ['status', 'pr']
    })
    expect(hook.current.autoCardLayout).toBe(true)
    await choose('compact')
    expect(hook.current.autoCardLayout).toBe(false)
    expect(phoneStore.values.has(AUTO_KEY)).toBe(false)
    expect(methods()).toEqual([])
    expect(view().worktreeCardProperties).toEqual(['status', 'pr'])
  })

  it('gives way to another shared layout once the host takes it', async () => {
    phoneStore.values.set(AUTO_KEY, 'true')
    const { hook, choose, methods, view } = await mountCardLayout()
    await choose('compact')
    expect(methods()).toEqual(['settings.update', 'ui.set'])
    expect(hook.current.autoCardLayout).toBe(false)
    expect(view().compactWorktreeCards).toBe(true)
  })

  it('says so when this phone cannot keep it', async () => {
    phoneStore.refuse = true
    const { hook, choose, errors } = await mountCardLayout()
    await choose('auto')
    expect(hook.current.autoCardLayout).toBe(false)
    expect(errors).toEqual(['Couldn’t save the card layout on this phone.'])
  })
})
