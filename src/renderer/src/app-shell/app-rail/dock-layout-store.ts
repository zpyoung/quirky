import { useSyncExternalStore } from 'react'
import {
  DEFAULT_DOCK_LAYOUT,
  migrateDockLayout,
  updateDockLayout,
  type DockLayout,
  type DockLayoutAction,
  type LegacyDockLayout
} from './dock-layout'
import { decodeDockLayout } from './dock-layout-codec'

const STORAGE_KEY = 'quirky:app-rail-layout'

type LayoutStorage = {
  read: () => string | null
  write: (raw: string) => void
  subscribe: (onChange: () => void) => () => void
}

export function createDockLayoutStore(storage: LayoutStorage) {
  let raw: string | null = null
  let layout = DEFAULT_DOCK_LAYOUT
  let cacheOnly = false
  let loaded = false
  const listeners = new Set<() => void>()
  let unsubscribe: (() => void) | undefined

  function refresh(): void {
    loaded = true
    if (!cacheOnly) {
      const stored = storage.read()
      if (raw !== stored) {
        raw = stored
        layout = (raw !== null ? decodeDockLayout(raw) : null) ?? DEFAULT_DOCK_LAYOUT
      }
    }
  }

  function getSnapshot(): DockLayout {
    if (!loaded) {
      refresh()
    }
    return layout
  }

  function publish(): void {
    for (const listener of listeners) {
      listener()
    }
  }

  function save(next: DockLayout): void {
    raw = JSON.stringify(next)
    layout = next
    try {
      storage.write(raw)
    } catch {
      // The current window still works when the browser has disabled persistent storage.
      cacheOnly = true
    }
    publish()
  }

  return {
    getSnapshot,
    subscribe(listener: () => void) {
      if (listeners.size === 0) {
        unsubscribe = storage.subscribe(() => {
          refresh()
          publish()
        })
        refresh()
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          unsubscribe?.()
          unsubscribe = undefined
        }
      }
    },
    initialize(legacy: LegacyDockLayout) {
      refresh()
      if (raw === null) {
        save(migrateDockLayout(legacy))
      }
    },
    dispatch(action: DockLayoutAction) {
      // Reduce against the latest stored layout, not the last painted window snapshot.
      refresh()
      const current = layout
      const next = updateDockLayout(current, action)
      if (current !== next) {
        save(next)
      }
    }
  }
}

export const dockLayoutStore = createDockLayoutStore({
  read: () => {
    try {
      return window.localStorage.getItem(STORAGE_KEY)
    } catch {
      return null
    }
  },
  write: (raw) => window.localStorage.setItem(STORAGE_KEY, raw),
  subscribe: (onChange) => {
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === STORAGE_KEY || event.key === null) {
        onChange()
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }
})

export function useDockLayout(): DockLayout {
  return useSyncExternalStore(dockLayoutStore.subscribe, dockLayoutStore.getSnapshot)
}
