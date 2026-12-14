import { DEFAULT_AVATAR_SETTINGS } from '../../shared/avatar/avatar-types'
import type { Store } from '../persistence'

type SettingsStore = Pick<Store, 'getSettings' | 'updateSettings' | 'onSettingsChanged'>

/**
 * The avatar's on/off setting. Your switch saves it with every listener told, so each window shows
 * what you chose. A change your switch made is not started again from the settings listener: the
 * switch starts the avatar itself, as your own start, so a Mercury avatar is never billed as work
 * nobody asked for. A change made anywhere else is reconciled as before.
 */
export function bindAvatarEnabledSetting(
  store: SettingsStore,
  on: { applied: (enabled: boolean) => void; reconcile: () => void }
): { write: (enabled: boolean) => void; stop: () => void } {
  let switching = false
  const stop = store.onSettingsChanged((updates) => {
    if (updates.avatar === undefined) {
      return
    }
    on.applied((store.getSettings().avatar ?? DEFAULT_AVATAR_SETTINGS).enabled)
    if (!switching) {
      on.reconcile()
    }
  })
  return {
    write: (enabled) => {
      switching = true
      try {
        const current = store.getSettings().avatar ?? DEFAULT_AVATAR_SETTINGS
        store.updateSettings({ avatar: { ...current, enabled } }, { notifyListeners: true })
      } finally {
        switching = false
      }
    },
    stop
  }
}
