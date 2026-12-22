import { useSyncExternalStore } from 'react'
import type { PluginsApi } from '../../../preload/api/plugin-host-api'
import type { PluginChatViewListEntry } from '../../../shared/plugins/plugin-chat-view'
import { rememberPluginChatViewNames } from './plugin-chat-view-name-memory'

/** `loading` until the first answer, `stale` when a later read failed, `unread` while none has
 *  succeeded, `recovery` while plugin recovery mode holds every view off, and `unsupported` where no
 *  plugin view can exist. */
export type PluginChatViewListing =
  | 'loading'
  | 'read'
  | 'stale'
  | 'unread'
  | 'recovery'
  | 'unsupported'

export type PluginChatViewDirectory = {
  listing: PluginChatViewListing
  views: readonly PluginChatViewListEntry[]
}

type PluginChatViewApi = Pick<
  PluginsApi,
  | 'chatViews'
  | 'chatViewsInRecovery'
  | 'onChatViewsChanged'
  | 'setMountedChatViews'
  | 'turnOnChatView'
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

/** Why a chosen view the list doesn't have isn't drawn; null while that can't matter. A list that
 *  couldn't be read can't say a view is gone. */
export function missingPluginChatViewReason(
  listing: PluginChatViewListing
): 'removed' | 'unchecked' | null {
  switch (listing) {
    case 'read':
      return 'removed'
    case 'stale':
    case 'unread':
      return 'unchecked'
    case 'loading':
    case 'recovery':
    case 'unsupported':
      return null
  }
}

const NO_VIEWS: PluginChatViewDirectory = { listing: 'unsupported', views: [] }
const RETRY_FIRST_DELAY_MS = 1_000
const RETRY_MAX_DELAY_MS = 60_000

let failures = 0
let retry: ReturnType<typeof setTimeout> | undefined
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

function withoutApproval(entry: PluginChatViewListEntry): PluginChatViewListEntry {
  if (entry.state === 'unavailable') {
    return entry
  }
  const { view: _view, kitMajor: _kitMajor, ...identity } = entry
  return { ...identity, state: 'unavailable', reason: 'unchecked' }
}

function load(api: PluginChatViewApi): void {
  const request = ++latest
  clearTimeout(retry)
  Promise.all([api.chatViews(), api.chatViewsInRecovery?.() ?? false]).then(
    ([views, recovery]) => {
      if (request === latest) {
        failures = 0
        rememberPluginChatViewNames(views)
        publish({ listing: recovery ? 'recovery' : 'read', views })
      }
    },
    (error: unknown) => {
      console.warn('[plugins] failed to list chat views:', error)
      const { listing, views } = snapshot()
      // recovery lasts as long as this process and holds no view, so there is nothing to retry
      if (request !== latest || listing === 'recovery') {
        return
      }
      // An approval may have been withdrawn since the last read, so none of its views may run.
      publish({
        listing: listing === 'read' || listing === 'stale' ? 'stale' : 'unread',
        views: views.map(withoutApproval)
      })
      retry = setTimeout(
        () => load(api),
        Math.min(RETRY_FIRST_DELAY_MS * 2 ** failures++, RETRY_MAX_DELAY_MS)
      )
    }
  )
}

/** Reads the list again now, without waiting for the next retry. */
export function reloadPluginChatViews(): void {
  const api = readPluginChatViewApi()
  if (api) {
    load(api)
  }
}

function snapshot(): PluginChatViewDirectory {
  if (directory === null) {
    directory = readPluginChatViewApi() ? { listing: 'loading', views: [] } : NO_VIEWS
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
