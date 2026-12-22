import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadDefaultSessionView,
  readSessionViewOverridesPreference,
  updateSessionViewOverride,
  type MobileSessionView
} from '../storage/session-view-preferences'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountHookAsync } from '../test-support/mounted-react'
import { useMobileSessionViewMode } from './use-mobile-session-view-mode'

const focusEffectRuntime = vi.hoisted(() => ({
  callback: null as null | (() => undefined | (() => void))
}))

vi.mock('expo-router', async () => {
  const react = await import('react')
  return {
    // Run the focus callback once on mount, mirroring a focus.
    useFocusEffect: (cb: () => undefined | (() => void)) => {
      focusEffectRuntime.callback = cb
      react.useEffect(() => cb(), [cb])
    }
  }
})

vi.mock('../storage/session-view-preferences', () => ({
  loadDefaultSessionView: vi.fn(),
  readSessionViewOverridesPreference: vi.fn(),
  updateSessionViewOverride: vi.fn()
}))

type Overrides = Map<string, MobileSessionView>

function overridesOf(...entries: [string, MobileSessionView][]): Overrides {
  return new Map(entries)
}

async function settle(run: () => void = () => {}): Promise<void> {
  await act(async () => {
    run()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mountViewMode(hostId = 'h', worktreeId = 'w') {
  const hook = await mountHookAsync(useMobileSessionViewMode, { hostId, worktreeId })
  await settle()
  return hook
}

async function mount(defaultView: MobileSessionView, overrides: Overrides = overridesOf()) {
  vi.mocked(loadDefaultSessionView).mockResolvedValue(defaultView)
  vi.mocked(readSessionViewOverridesPreference).mockResolvedValue({ overrides, loaded: true })
  return mountViewMode()
}

/** Holds the overrides read open until the test resolves it. */
function gateOverrides() {
  const load = deferredPromise<Overrides>()
  vi.mocked(readSessionViewOverridesPreference).mockReturnValue(
    load.promise.then((overrides) => ({ overrides, loaded: true }))
  )
  return load
}

describe('useMobileSessionViewMode', () => {
  beforeEach(() => {
    vi.mocked(loadDefaultSessionView).mockReset().mockResolvedValue('terminal')
    vi.mocked(readSessionViewOverridesPreference)
      .mockReset()
      .mockResolvedValue({ overrides: new Map(), loaded: true })
    vi.mocked(updateSessionViewOverride).mockReset().mockResolvedValue(undefined)
    focusEffectRuntime.callback = null
  })

  it('follows the default when a tab has no override', async () => {
    const terminalDefault = await mount('terminal')
    expect(terminalDefault.current.isTabChatView('t1')).toBe(false)
    terminalDefault.unmount()

    const chatDefault = await mount('chat')
    expect(chatDefault.current.isTabChatView('t1')).toBe(true)
  })

  it('lets a per-tab override win over the default', async () => {
    const hook = await mount('chat', overridesOf(['t1', 'terminal']))
    expect(hook.current.isTabChatView('t1')).toBe(false)
    expect(hook.current.isTabChatView('t2')).toBe(true)
  })

  it('reloads the default on refocus after Settings changes it', async () => {
    const hook = await mount('terminal')
    expect(hook.current.isTabChatView('t1')).toBe(false)
    vi.mocked(loadDefaultSessionView).mockResolvedValue('chat')

    await settle(() => focusEffectRuntime.callback?.())

    expect(hook.current.isTabChatView('t1')).toBe(true)
  })

  it.each([
    ['toggles from the effective view and persists the override', 'chat', 'terminal', false],
    ['toggles a terminal-default tab into chat', 'terminal', 'chat', true]
  ] as const)('%s', async (_name, defaultView, persisted, chatAfter) => {
    const hook = await mount(defaultView)

    await settle(() => hook.current.toggleTabChatView('t1'))

    expect(updateSessionViewOverride).toHaveBeenLastCalledWith('h', 'w', 't1', persisted)
    expect(hook.current.isTabChatView('t1')).toBe(chatAfter)
    expect(readSessionViewOverridesPreference).toHaveBeenCalledTimes(1)
  })

  it('does not expose overrides from the previous host while the next scope loads', async () => {
    const nextScopeLoad = deferredPromise<Overrides>()
    vi.mocked(readSessionViewOverridesPreference).mockImplementation((hostId) =>
      hostId === 'h1'
        ? Promise.resolve({ overrides: overridesOf(['same-tab-id', 'chat']), loaded: true })
        : nextScopeLoad.promise.then((overrides) => ({ overrides, loaded: true }))
    )
    const hook = await mountViewMode('h1', 'w1')
    expect(hook.current.isTabChatView('same-tab-id')).toBe(true)

    await settle(() => hook.rerender({ hostId: 'h2', worktreeId: 'w2' }))
    expect(hook.current.isTabChatView('same-tab-id')).toBe(false)

    await settle(() => nextScopeLoad.resolve(new Map()))
  })

  it('merges an explicit terminal choice made during load with the other persisted overrides', async () => {
    vi.mocked(loadDefaultSessionView).mockResolvedValue('chat')
    const overridesLoad = gateOverrides()
    const hook = await mountViewMode()

    act(() => hook.current.setTabView('new-tab', 'terminal'))
    expect(hook.current.isTabChatView('new-tab')).toBe(false)
    expect(updateSessionViewOverride).toHaveBeenCalledWith('h', 'w', 'new-tab', 'terminal')

    await settle(() => overridesLoad.resolve(overridesOf(['saved-tab', 'chat'])))

    expect(hook.current.isTabChatView('saved-tab')).toBe(true)
    expect(hook.current.isTabChatView('new-tab')).toBe(false)
  })

  it('toggles from the fail-closed view while overrides load under a chat default', async () => {
    vi.mocked(loadDefaultSessionView).mockResolvedValue('chat')
    const overridesLoad = gateOverrides()
    const hook = await mountViewMode()

    expect(hook.current.isTabChatView('new-tab')).toBe(false)
    act(() => hook.current.toggleTabChatView('new-tab'))

    expect(updateSessionViewOverride).toHaveBeenCalledWith('h', 'w', 'new-tab', 'chat')
    expect(hook.current.isTabChatView('new-tab')).toBe(true)

    await settle(() => overridesLoad.resolve(new Map()))
  })

  it('submits rapid mutations in event order', async () => {
    const hook = await mount('terminal')
    act(() => hook.current.toggleTabChatView('t1'))
    act(() => hook.current.toggleTabChatView('t2'))

    expect(updateSessionViewOverride).toHaveBeenNthCalledWith(1, 'h', 'w', 't1', 'chat')
    expect(updateSessionViewOverride).toHaveBeenNthCalledWith(2, 'h', 'w', 't2', 'chat')
  })

  it('reconciles the latest optimistic override when persistence fails', async () => {
    vi.mocked(updateSessionViewOverride).mockRejectedValue(new Error('storage unavailable'))
    const hook = await mount('terminal', overridesOf(['t1', 'terminal']))

    await settle(() => hook.current.toggleTabChatView('t1'))

    expect(hook.current.isTabChatView('t1')).toBe(false)
    expect(readSessionViewOverridesPreference).toHaveBeenCalledTimes(2)
  })

  it('does not let an older failed override roll back a newer choice', async () => {
    const recoveryLoad = deferredPromise<Overrides>()
    vi.mocked(updateSessionViewOverride)
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValueOnce(undefined)
    const hook = await mount('terminal')
    vi.mocked(readSessionViewOverridesPreference).mockReturnValueOnce(
      recoveryLoad.promise.then((overrides) => ({ overrides, loaded: true }))
    )

    await settle(() => hook.current.toggleTabChatView('t1'))
    act(() => hook.current.toggleTabChatView('t1'))

    await settle(() => recoveryLoad.resolve(overridesOf(['t1', 'chat'])))

    expect(hook.current.isTabChatView('t1')).toBe(false)
    expect(updateSessionViewOverride).toHaveBeenNthCalledWith(2, 'h', 'w', 't1', 'terminal')
  })

  it('fails closed when both an override write and its recovery read fail', async () => {
    vi.mocked(updateSessionViewOverride).mockRejectedValue(new Error('storage unavailable'))
    const hook = await mount('chat', overridesOf(['t1', 'terminal']))
    vi.mocked(readSessionViewOverridesPreference).mockResolvedValueOnce({
      overrides: new Map(),
      loaded: false
    })

    await settle(() => hook.current.toggleTabChatView('t1'))

    expect(hook.current.isTabChatView('t1')).toBe(false)
    expect(readSessionViewOverridesPreference).toHaveBeenCalledTimes(2)
  })

  it('finishes an early toggle save after the route unmounts', async () => {
    const overridesLoad = gateOverrides()
    const hook = await mountViewMode()
    act(() => hook.current.toggleTabChatView('new-tab'))
    hook.unmount()

    await settle(() => overridesLoad.resolve(overridesOf(['saved-tab', 'terminal'])))

    expect(updateSessionViewOverride).toHaveBeenCalledWith('h', 'w', 'new-tab', 'chat')
  })

  it('does not reload a failed override after the route unmounts', async () => {
    const failedWrite = deferredPromise<void>()
    vi.mocked(updateSessionViewOverride).mockReturnValue(failedWrite.promise)
    const hook = await mount('terminal')

    act(() => hook.current.toggleTabChatView('t1'))
    hook.unmount()
    await settle(() => failedWrite.reject(new Error('storage unavailable')))

    expect(readSessionViewOverridesPreference).toHaveBeenCalledTimes(1)
  })

  it('fails closed to terminal when overrides cannot be read under a chat default', async () => {
    vi.mocked(loadDefaultSessionView).mockResolvedValue('chat')
    vi.mocked(readSessionViewOverridesPreference).mockResolvedValue({
      overrides: new Map(),
      loaded: false
    })

    const hook = await mountViewMode()

    expect(hook.current.isTabChatView('t1')).toBe(false)
  })
})
