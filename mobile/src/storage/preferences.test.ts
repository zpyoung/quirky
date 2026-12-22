import AsyncStorage from '@react-native-async-storage/async-storage'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import {
  HOST_DOCK_MAX_WIDTH,
  HOST_DOCK_MIN_WIDTH,
  HOST_SIDEBAR_MAX_WIDTH,
  HOST_SIDEBAR_MIN_WIDTH,
  clampHostDockWidth,
  clampHostSidebarWidth,
  loadDisabledTerminalLiveInputHandles,
  loadHostSidebarWidth,
  loadPushNotificationsEnabled,
  loadTerminalAutocompleteEnabled,
  loadTerminalLinkOpenMode,
  readPushNotificationsPreference,
  readDisabledTerminalLiveInputHandlesPreference,
  saveDisabledTerminalLiveInputHandles,
  saveHostSidebarWidth,
  savePushNotificationsEnabled,
  saveTerminalAutocompleteEnabled,
  saveTerminalLinkOpenMode
} from './preferences'
import {
  loadDefaultSessionView,
  loadSessionViewOverrides,
  readDefaultSessionViewPreference,
  readSessionViewOverridesPreference,
  saveDefaultSessionView,
  updateSessionViewOverride
} from './session-view-preferences'

const getItem = vi.mocked(AsyncStorage.getItem)
const setItem = vi.mocked(AsyncStorage.setItem)
const unavailable = () => new Error('storage unavailable')
const stored = (value: string | null) => getItem.mockResolvedValue(value)
const unreadable = () => getItem.mockRejectedValue(unavailable())

/** A real key-value store behind the spies: the mirrored write path reads a key back. */
function memoryStore(initial: [string, string][] = []) {
  const values = new Map(initial)
  getItem.mockImplementation(async (key) => values.get(key) ?? null)
  setItem.mockImplementation(async (key, value) => {
    values.set(key, value)
  })
  return values
}

/** One stored value whose first write waits for `release`. */
function blockedFirstWrite(initial: string) {
  const gate = deferredPromise<void>()
  let value = initial
  getItem.mockImplementation(async () => value)
  setItem
    .mockImplementationOnce(async (_key, next) => {
      await gate.promise
      value = next
    })
    .mockImplementation(async (_key, next) => {
      value = next
    })
  return { release: () => gate.resolve() }
}

beforeEach(() => {
  getItem.mockReset()
  setItem.mockReset()
})

describe('session view preference', () => {
  it('defaults to terminal and persists the chat default', async () => {
    stored(null)
    await expect(loadDefaultSessionView()).resolves.toBe('terminal')
    expect(AsyncStorage.getItem).toHaveBeenCalledWith('quirky:defaultSessionView')

    await saveDefaultSessionView('chat')
    expect(setItem).toHaveBeenCalledWith('quirky:defaultSessionView', 'chat')

    stored('bogus')
    await expect(loadDefaultSessionView()).resolves.toBe('terminal')
  })

  it.each([
    [null, null, false],
    ['chat', 'chat', true],
    ['bogus', null, true]
  ])('reads a stored %s as preference %s', async (raw, value, hasStoredValue) => {
    stored(raw)
    await expect(readDefaultSessionViewPreference()).resolves.toEqual({
      value,
      loaded: true,
      hasStoredValue
    })
  })

  it('marks an unreadable default as not loaded so the opt-in gate can bail', async () => {
    unreadable()
    await expect(readDefaultSessionViewPreference()).resolves.toEqual({
      value: null,
      loaded: false,
      hasStoredValue: false
    })
    await expect(loadDefaultSessionView()).resolves.toBe('terminal')
  })

  it('loads and updates per-tab overrides under a host-and-worktree scoped key', async () => {
    const key = 'quirky:nativeChatTabs:host%2Fone:folder%3AC%3A%5Crepo'
    stored(JSON.stringify({ 'tab-1': 'chat', 'tab-2': 'terminal', 'tab-3': 'bogus' }))

    const loaded = await loadSessionViewOverrides('host/one', 'folder:C:\\repo')
    expect([...loaded.entries()]).toEqual([
      ['tab-1', 'chat'],
      ['tab-2', 'terminal']
    ])
    expect(AsyncStorage.getItem).toHaveBeenCalledWith(key)

    await updateSessionViewOverride('host/one', 'folder:C:\\repo', 'tab-2', 'chat')
    expect(setItem).toHaveBeenCalledWith(key, JSON.stringify({ 'tab-1': 'chat', 'tab-2': 'chat' }))
  })

  it('migrates the legacy array format to chat overrides', async () => {
    stored(JSON.stringify(['tab-1', 42, 'tab-2']))
    const loaded = await loadSessionViewOverrides('host', 'wt')
    expect([...loaded.entries()]).toEqual([
      ['tab-1', 'chat'],
      ['tab-2', 'chat']
    ])
  })

  it('serializes default writes across callers and makes reads wait for the latest', async () => {
    const write = blockedFirstWrite('terminal')
    const older = saveDefaultSessionView('chat')
    await Promise.resolve()
    const newer = saveDefaultSessionView('terminal')
    const reloaded = loadDefaultSessionView()
    await Promise.resolve()

    expect(setItem).toHaveBeenCalledTimes(1)
    write.release()
    await Promise.all([older, newer])

    await expect(reloaded).resolves.toBe('terminal')
    expect(setItem).toHaveBeenNthCalledWith(1, 'quirky:defaultSessionView', 'chat')
    expect(setItem).toHaveBeenNthCalledWith(2, 'quirky:defaultSessionView', 'terminal')
  })

  it('continues the shared default queue after a failed write', async () => {
    let value = 'terminal'
    getItem.mockImplementation(async () => value)
    setItem.mockRejectedValueOnce(unavailable()).mockImplementation(async (_key, next) => {
      value = next
    })

    const failed = expect(saveDefaultSessionView('terminal')).rejects.toThrow('storage unavailable')
    const latest = saveDefaultSessionView('chat')
    await failed
    await latest

    await expect(loadDefaultSessionView()).resolves.toBe('chat')
    expect(setItem).toHaveBeenCalledTimes(2)
  })

  it('orders per-tab mutations across callers without losing saved siblings', async () => {
    const write = blockedFirstWrite(JSON.stringify({ saved: 'chat' }))
    const first = updateSessionViewOverride('host', 'worktree', 'first', 'terminal')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    const second = updateSessionViewOverride('host', 'worktree', 'second', 'chat')
    const reloaded = loadSessionViewOverrides('host', 'worktree')

    expect(setItem).toHaveBeenCalledTimes(1)
    write.release()
    await Promise.all([first, second])

    await expect(reloaded).resolves.toEqual(
      new Map([
        ['saved', 'chat'],
        ['first', 'terminal'],
        ['second', 'chat']
      ])
    )
  })

  it('does not globally block updates for a different host and worktree', async () => {
    const blockedWrite = deferredPromise<void>()
    stored(null)
    setItem.mockImplementation(async (key) => {
      if (key.includes('blocked-host')) {
        await blockedWrite.promise
      }
    })

    const blocked = updateSessionViewOverride('blocked-host', 'worktree', 'tab', 'chat')
    await Promise.resolve()
    await Promise.resolve()
    await updateSessionViewOverride('other-host', 'worktree', 'tab', 'terminal')

    expect(setItem).toHaveBeenCalledWith(
      'quirky:nativeChatTabs:other-host:worktree',
      JSON.stringify({ tab: 'terminal' })
    )
    blockedWrite.resolve()
    await blocked
  })

  it('continues a scoped override queue after a failed write', async () => {
    let value: string | null = null
    getItem.mockImplementation(async () => value)
    setItem.mockRejectedValueOnce(unavailable()).mockImplementation(async (_key, next) => {
      value = next
    })

    const failed = updateSessionViewOverride('host', 'worktree', 'first', 'chat')
    const latest = updateSessionViewOverride('host', 'worktree', 'second', 'terminal')
    await expect(failed).rejects.toThrow('storage unavailable')
    await latest

    await expect(loadSessionViewOverrides('host', 'worktree')).resolves.toEqual(
      new Map([['second', 'terminal']])
    )
  })

  it('does not replace saved overrides after a transient read failure', async () => {
    unreadable()
    await expect(readSessionViewOverridesPreference('host', 'worktree')).resolves.toEqual({
      overrides: new Map(),
      loaded: false
    })
    await expect(updateSessionViewOverride('host', 'worktree', 'tab', 'chat')).rejects.toThrow(
      'Session view overrides could not be read'
    )
    expect(setItem).not.toHaveBeenCalled()
  })

  it('repairs invalid preference data on the next user mutation', async () => {
    stored('not-json')
    await updateSessionViewOverride('host', 'worktree', 'tab', 'chat')
    expect(setItem).toHaveBeenCalledWith(
      'quirky:nativeChatTabs:host:worktree',
      JSON.stringify({ tab: 'chat' })
    )
  })
})

describe('push notification preference', () => {
  it.each(['true', 'false'])('requires fresh consent for legacy choice %s', async (legacy) => {
    memoryStore([['quirky:pushNotificationsEnabled', legacy]])
    await expect(readPushNotificationsPreference()).resolves.toEqual({ value: null, loaded: true })
    await expect(loadPushNotificationsEnabled()).resolves.toBe(false)
  })

  it('distinguishes an unset preference from an explicit disabled choice', async () => {
    memoryStore([['quirky:remotePushEnabled', 'true']])
    await expect(readPushNotificationsPreference()).resolves.toEqual({ value: null, loaded: true })
    await expect(loadPushNotificationsEnabled()).resolves.toBe(false)

    stored('false')
    await expect(readPushNotificationsPreference()).resolves.toEqual({ value: false, loaded: true })
  })

  it('reports storage failures without enabling notifications', async () => {
    unreadable()
    await expect(readPushNotificationsPreference()).resolves.toEqual({ value: null, loaded: false })
    await expect(loadPushNotificationsEnabled()).resolves.toBe(false)
  })

  it('persists and reloads master consent', async () => {
    const values = memoryStore()
    for (const enabled of [true, false]) {
      await savePushNotificationsEnabled(enabled)
      await expect(loadPushNotificationsEnabled()).resolves.toBe(enabled)
    }
    expect([...values]).toEqual([['quirky:pushServiceNotificationsEnabled', 'false']])
  })
})

describe('terminal autocomplete preference', () => {
  it.each([
    [null, false],
    ['true', true],
    ['false', false]
  ])('loads a stored %s as %s', async (raw, enabled) => {
    stored(raw)
    await expect(loadTerminalAutocompleteEnabled()).resolves.toBe(enabled)
    expect(AsyncStorage.getItem).toHaveBeenCalledWith('quirky:terminalAutocompleteEnabled')
  })

  it('falls back to disabled when storage cannot be read', async () => {
    unreadable()
    await expect(loadTerminalAutocompleteEnabled()).resolves.toBe(false)
  })

  it.each([true, false])('persists %s', async (enabled) => {
    await saveTerminalAutocompleteEnabled(enabled)
    expect(setItem).toHaveBeenCalledWith('quirky:terminalAutocompleteEnabled', String(enabled))
  })
})

describe('terminal live input disabled handles preference', () => {
  const load = () => loadDisabledTerminalLiveInputHandles('host-1', 'worktree-1')
  const read = () => readDisabledTerminalLiveInputHandlesPreference('host-1', 'worktree-1')

  it('defaults to no disabled handles when unset', async () => {
    stored(null)
    await expect(load()).resolves.toEqual(new Set())
    await expect(read()).resolves.toEqual({ handles: new Set(), loaded: true })
  })

  it('loads only string terminal handles from storage', async () => {
    stored(JSON.stringify(['pty-1', 42, 'pty-2']))
    await expect(load()).resolves.toEqual(new Set(['pty-1', 'pty-2']))
  })

  it('falls back to no disabled handles for invalid or unreadable storage', async () => {
    stored('not-json')
    await expect(load()).resolves.toEqual(new Set())

    unreadable()
    await expect(load()).resolves.toEqual(new Set())
    await expect(read()).resolves.toEqual({ handles: new Set(), loaded: false })
  })

  it('persists disabled handles per host and worktree', async () => {
    await saveDisabledTerminalLiveInputHandles(
      'host/one',
      'folder:C:\\repo',
      new Set(['pty-2', 'pty-1'])
    )
    expect(setItem).toHaveBeenCalledWith(
      'quirky:terminalLiveInputDisabled:host%2Fone:folder%3AC%3A%5Crepo',
      JSON.stringify(['pty-2', 'pty-1'])
    )
  })
})

describe('host sidebar and dock width preferences', () => {
  it.each([
    ['sidebar', clampHostSidebarWidth, HOST_SIDEBAR_MIN_WIDTH, HOST_SIDEBAR_MAX_WIDTH],
    ['dock', clampHostDockWidth, HOST_DOCK_MIN_WIDTH, HOST_DOCK_MAX_WIDTH]
  ])('clamps saved widths to the supported %s range', (_name, clamp, min, max) => {
    expect(clamp(min - 10)).toBe(min)
    expect(clamp(max + 10)).toBe(max)
    expect(clamp(337.6)).toBe(338)
  })

  it('has no saved width for missing, invalid, or unreadable storage', async () => {
    stored(null)
    await expect(loadHostSidebarWidth()).resolves.toBeNull()
    stored('not-a-number')
    await expect(loadHostSidebarWidth()).resolves.toBeNull()
    unreadable()
    await expect(loadHostSidebarWidth()).resolves.toBeNull()
  })

  it('loads and persists clamped sidebar widths', async () => {
    stored(String(HOST_SIDEBAR_MAX_WIDTH + 20))
    await expect(loadHostSidebarWidth()).resolves.toBe(HOST_SIDEBAR_MAX_WIDTH)

    await saveHostSidebarWidth(HOST_SIDEBAR_MIN_WIDTH - 20)
    expect(setItem).toHaveBeenCalledWith('quirky:hostSidebarWidth', String(HOST_SIDEBAR_MIN_WIDTH))
  })
})

describe('terminal link open mode preference', () => {
  it.each([
    [null, 'quirky-browser'],
    ['phone-browser', 'phone-browser'],
    ['external', 'quirky-browser']
  ])('loads a stored %s as %s', async (raw, mode) => {
    stored(raw)
    await expect(loadTerminalLinkOpenMode()).resolves.toBe(mode)
    expect(AsyncStorage.getItem).toHaveBeenCalledWith('quirky:terminalLinkOpenMode')
  })

  it('falls back to Quirky browser when storage cannot be read', async () => {
    unreadable()
    await expect(loadTerminalLinkOpenMode()).resolves.toBe('quirky-browser')
  })

  it('orders writes across settings mounts and makes readers wait for the latest choice', async () => {
    const firstWrite = deferredPromise<void>()
    let value = 'quirky-browser'
    getItem.mockImplementation(async () => value)
    setItem.mockImplementation(async (_key, next) => {
      if (next === 'phone-browser') {
        await firstWrite.promise
      }
      value = next
    })
    const firstMount = saveTerminalLinkOpenMode('phone-browser')
    const secondMount = saveTerminalLinkOpenMode('quirky-browser')
    const reader = loadTerminalLinkOpenMode()
    await Promise.resolve()
    expect(value).toBe('quirky-browser')
    firstWrite.resolve()
    await Promise.all([firstMount, secondMount])
    await expect(reader).resolves.toBe('quirky-browser')
    expect(value).toBe('quirky-browser')
  })

  it('persists the selected mode', async () => {
    await saveTerminalLinkOpenMode('phone-browser')
    expect(setItem).toHaveBeenCalledWith('quirky:terminalLinkOpenMode', 'phone-browser')
  })
})
