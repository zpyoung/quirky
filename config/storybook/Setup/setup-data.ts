import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { GlobalSettings } from '../../../src/shared/global-settings-types'
import type { ImportReport } from '../../../src/shared/import-from-orca-types'
import type { NotificationDeliveryProbeResult } from '../../../src/shared/notification-settings-types'
import type { PreflightStatus } from '../../../src/preload/api-types'

export type SetupApi = { [Key in keyof Window['api']]?: Partial<Window['api'][Key]> }

export function replaceProperty(target: object, key: PropertyKey, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
  return () => {
    if (previous) {
      Object.defineProperty(target, key, previous)
    } else {
      Reflect.deleteProperty(target, key)
    }
  }
}

export type SetupSession = {
  store?: Partial<AppState>
  api?: SetupApi
  prepare?: () => () => void
}

// Mount production children only after their story-specific bridge and store are installed.
export function useSetupSession(createSession: () => SetupSession): boolean {
  const [ready, setReady] = useState(false)
  const [create] = useState(() => createSession)
  useEffect(() => {
    let disposed = false
    let restore: (() => void) | undefined

    // Passive cleanups run parent-first. Queue teardown after the production
    // children have cleaned up, and install the next session after that teardown.
    queueMicrotask(() => {
      if (disposed) {
        return
      }
      const { api, store, prepare } = create()
      const restoreEnvironment = prepare?.()
      const previous = useAppStore.getState()
      const restoreStore = store
        ? Object.fromEntries(Object.entries(previous).filter(([key]) => Object.hasOwn(store, key)))
        : undefined

      const bridge: SetupApi | undefined = api && (window.api ?? {})
      const restoreBridge =
        bridge && !window.api ? replaceProperty(window, 'api', bridge) : undefined
      const restoreNamespaces =
        api && bridge
          ? (Object.keys(api) as (keyof SetupApi)[]).map((key) =>
              replaceProperty(bridge, key, { ...bridge[key], ...api[key] })
            )
          : []
      if (store) {
        useAppStore.setState(store)
      }
      restore = () => {
        if (restoreStore) {
          useAppStore.setState(restoreStore)
        }
        for (const restoreNamespace of restoreNamespaces) {
          restoreNamespace()
        }
        if (window.api === bridge) {
          restoreBridge?.()
        }
        restoreEnvironment?.()
      }
      setReady(true)
    })

    return () => {
      disposed = true
      queueMicrotask(() => restore?.())
    }
  }, [create])
  return ready
}

export function pinStorageKeys(keys: readonly string[]): () => void {
  const previous = keys.map((key): [string, string | null] => [key, localStorage.getItem(key)])
  for (const key of keys) {
    localStorage.removeItem(key)
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === null) {
        localStorage.removeItem(key)
      } else {
        localStorage.setItem(key, value)
      }
    }
  }
}

export function macUserAgent(): () => void {
  return replaceProperty(navigator, 'userAgent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
}

export function setupSettings(theme: GlobalSettings['theme'] = 'dark'): GlobalSettings {
  return { ...getDefaultSettings('/Users/story'), theme }
}

export const updateSetupSettings: AppState['updateSettings'] = async (update) => {
  useAppStore.setState(({ settings }) => ({
    settings: { ...(settings ?? setupSettings()), ...update }
  }))
}

export function githubStatus(installed: boolean, authenticated = false): PreflightStatus {
  return { git: { installed: true }, gh: { installed, authenticated } }
}

export const setupShell: SetupApi['shell'] = {
  openUrl: async () => {},
  pickAudio: async () => null
}

export function notificationBridge(
  state: NotificationDeliveryProbeResult['state'] | 'checking' = 'delivered'
): SetupApi['notifications'] {
  let probeState = state === 'checking' ? 'delivered' : state
  return {
    getPermissionStatus: async () => ({ platform: 'darwin', supported: true, requested: true }),
    probeDelivery: () =>
      state === 'checking'
        ? new Promise(() => {})
        : Promise.resolve({ state: probeState, authoritative: true }),
    openSystemSettings: async () => {},
    dispatch: async () => {
      probeState = 'delivered'
      return { delivered: true }
    },
    playSound: async () => ({ played: true })
  }
}

const importBase: ImportReport = {
  mode: 'first-run',
  ok: true,
  imported: {},
  notImported: [],
  normalizedAway: {},
  skippedSecrets: [],
  keychainItem: null,
  copiedFiles: [],
  errors: []
}

export const importReports = {
  complete: { ...importBase, imported: { repos: 3, worktrees: 5 }, keychainItem: 'primary' },
  empty: { ...importBase, mode: 'rerun' },
  denied: {
    ...importBase,
    ok: false,
    errors: [{ code: 'KEYCHAIN_DENIED', message: 'Access denied' }]
  },
  rollback: {
    ...importBase,
    ok: false,
    errors: [{ code: 'WRITE_FAILED', message: 'The destination could not be written.' }]
  }
} satisfies Record<string, ImportReport>
