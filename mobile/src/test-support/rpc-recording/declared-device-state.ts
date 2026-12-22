import { nativeStoreModule, partialNativeModule } from './native-module-traps'

/** Reads answer only from the declaration; writes are effects and never feed back. */
type DeclaredNotification = {
  readonly request: {
    readonly identifier: string
    readonly content: { readonly data?: unknown }
    readonly trigger?: unknown
  }
}
export type DeclaredDeviceState = {
  readonly deviceStore?: Readonly<Record<string, string>>
  readonly deviceState?: { readonly notificationTray?: readonly DeclaredNotification[] }
}
type DeviceEffect = (name: string, value: unknown) => void

/** The write sink is bound at mount because the effect recorder belongs to one run. */
export function declaredDeviceSubstitutes(declared: DeclaredDeviceState): {
  substitutes: ReadonlyMap<string, unknown>
  bind: (effect: DeviceEffect) => void
} {
  let sink: DeviceEffect | undefined
  const effect: DeviceEffect = (name, value) => {
    if (!sink) {
      throw new Error(`Declared device effect before mount: ${name}`)
    }
    sink(name, value)
  }
  const substitutes = new Map<string, unknown>()
  const store = declared.deviceStore
  if (store) {
    substitutes.set('@react-native-async-storage/async-storage', declaredDeviceStore(store, effect))
  }
  const tray = declared.deviceState?.notificationTray
  if (tray) {
    substitutes.set('expo-notifications', declaredNotificationTray(tray, effect))
  }
  return {
    substitutes,
    bind: (bound) => {
      sink = bound
    }
  }
}

function declaredDeviceStore(
  entries: Readonly<Record<string, string>>,
  effect: DeviceEffect
): unknown {
  return nativeStoreModule('@react-native-async-storage/async-storage', {
    getItem: (key: string) => Promise.resolve(entries[key] ?? null),
    setItem: (key: string, value: string) => {
      effect('device-store.setItem', { key, value })
      return Promise.resolve()
    },
    removeItem: (key: string) => {
      effect('device-store.removeItem', { key })
      return Promise.resolve()
    }
  })
}

function declaredNotificationTray(
  tray: readonly DeclaredNotification[],
  effect: DeviceEffect
): unknown {
  return partialNativeModule('expo-notifications', {
    // Namespace-imported by every consumer, so the marker keeps reads going through the trap; see
    // the `__esModule` paragraph in `native-module-traps.ts`.
    __esModule: true,
    // Cloned per read, so mutating a notification cannot change the next read.
    getPresentedNotificationsAsync: () => Promise.resolve(structuredClone(tray)),
    dismissNotificationAsync: (identifier: string) => {
      effect('notification-tray.dismiss', { identifier })
      return Promise.resolve()
    }
  })
}
