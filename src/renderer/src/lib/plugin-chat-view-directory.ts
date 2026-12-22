import { useSyncExternalStore } from 'react'
import type { PluginsApi } from '../../../preload/api/plugin-host-api'
import type { PluginChatViewListEntry } from '../../../shared/plugins/plugin-chat-view'

export type PluginChatViewDirectory = {
  /** False until this computer's main process has answered once. */
  loaded: boolean
  views: readonly PluginChatViewListEntry[]
}

type PluginChatViewApi = Pick<
  PluginsApi,
  'chatViews' | 'onChatViewsChanged' | 'setMountedChatViews' | 'turnOnChatView'
>

/** The desktop's chat view calls, or null in the web client: a paired host never supplies a view. */
export function readPluginChatViewApi(): PluginChatViewApi | null {
  if (typeof window === 'undefined' || Reflect.get(window, '__QUIRKY_WEB_CLIENT__') === true) {
    return null
  }
  const api: unknown = window.api
  if (typeof api !== 'object' || api === null || !('plugins' in api)) {
    return null
  }
  const plugins: unknown = api.plugins
  return typeof plugins === 'object' && plugins !== null && 'chatViews' in plugins
    ? window.api.plugins
    : null
}

const NO_VIEWS: PluginChatViewDirectory = { loaded: true, views: [] }

let directory: PluginChatViewDirectory | null = null
let watching = false
let latest = 0
const listeners = new Set<() => void>()

function publish(next: PluginChatViewDirectory): void {
  directory = next
  for (const listener of listeners) {
    listener()
  }
}

function load(api: PluginChatViewApi): void {
  const request = ++latest
  api.chatViews().then(
    (views) => {
      if (request === latest) {
        publish({ loaded: true, views })
      }
    },
    (error: unknown) => {
      console.warn('[plugins] failed to list chat views:', error)
      if (request === latest) {
        publish({ loaded: true, views: directory?.views ?? [] })
      }
    }
  )
}

function snapshot(): PluginChatViewDirectory {
  if (directory === null) {
    directory = readPluginChatViewApi() ? { loaded: false, views: [] } : NO_VIEWS
  }
  return directory
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const api = readPluginChatViewApi()
  if (api && !watching) {
    watching = true
    api.onChatViewsChanged(() => load(api))
    load(api)
  }
  return () => {
    listeners.delete(listener)
  }
}

/** This computer's plugin chat views, kept current. */
export function usePluginChatViews(): PluginChatViewDirectory {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
