import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_AVATAR_SETTINGS } from '../../shared/avatar/avatar-types'
import { getDefaultSettings } from '../../shared/constants'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { bindAvatarEnabledSetting } from './avatar-enabled-setting'

/** The settings store as it behaves: listeners hear only an update that asks to notify them. */
function settingsStore() {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home/test'),
    avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: false }
  }
  type Listener = (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  const listeners = new Set<Listener>()
  return {
    getSettings: () => settings,
    updateSettings: vi.fn(
      (updates: Partial<GlobalSettings>, options: { notifyListeners?: boolean } = {}) => {
        settings = { ...settings, ...updates }
        if (options.notifyListeners === true) {
          for (const listener of listeners) {
            listener(updates, settings)
          }
        }
        return settings
      }
    ),
    onSettingsChanged: (listener: Listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** What a window hears: the renderer's settings follow only notified updates. */
    windowSees: () => {
      let seen: boolean | undefined
      listeners.add((updates) => (seen = updates.avatar?.enabled))
      return () => seen
    }
  }
}

describe("the avatar's on/off setting", () => {
  it('tells every window when your switch turns the avatar on, without a second start from the listener', () => {
    const store = settingsStore()
    const applied = vi.fn()
    const reconcile = vi.fn()
    const setting = bindAvatarEnabledSetting(store, { applied, reconcile })
    const window = store.windowSees()

    setting.write(true)

    expect(window()).toBe(true)
    expect(store.getSettings().avatar?.enabled).toBe(true)
    expect(applied).toHaveBeenCalledExactlyOnceWith(true)
    // your switch starts the avatar itself, as your own start
    expect(reconcile).not.toHaveBeenCalled()
  })

  it('reconciles a change made anywhere else', () => {
    const store = settingsStore()
    const applied = vi.fn()
    const reconcile = vi.fn()
    bindAvatarEnabledSetting(store, { applied, reconcile })

    store.updateSettings(
      { avatar: { ...DEFAULT_AVATAR_SETTINGS, enabled: true } },
      { notifyListeners: true }
    )

    expect(applied).toHaveBeenCalledExactlyOnceWith(true)
    expect(reconcile).toHaveBeenCalledOnce()
  })
})
