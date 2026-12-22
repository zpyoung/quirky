import { useSyncExternalStore } from 'react'
import type {
  PluginChatViewNoticeState,
  PluginChatViewProblem,
  ReadyPluginChatView
} from './plugin-chat-view-selection'

type Crash = { count: number; entryUrl: string; detail: string; blocked: boolean }

const crashes = new Map<string, Crash>()
const loadFailures = new Map<string, PluginChatViewProblem>()
const dismissed = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

const crashKey = (sessionId: string, viewKey: string): string => `${sessionId}\0${viewKey}`
// recovery is the whole window's state, so dismissing it once quiets every chat
const noticeKey = (sessionId: string, notice: PluginChatViewNoticeState): string =>
  notice.reason === 'recovery' ? notice.reason : `${sessionId}\0${notice.viewKey}\0${notice.reason}`

function publish(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

export function recordPluginChatViewCrash(
  sessionId: string,
  view: ReadyPluginChatView,
  detail: string
): void {
  const key = crashKey(sessionId, view.viewKey)
  const count = (crashes.get(key)?.count ?? 0) + 1
  crashes.set(key, { count, entryUrl: view.view.entryUrl, detail, blocked: true })
  dismissed.delete(`${key}\0crashed`)
  publish()
}

export function recordPluginChatViewLoadFailure(
  entryUrl: string,
  problem: PluginChatViewProblem
): void {
  loadFailures.set(entryUrl, problem)
  publish()
}

/** Lets a chat try a view again after a crash or a failed load. */
export function retryPluginChatView(sessionId: string, viewKey: string, entryUrl?: string): void {
  const crash = crashes.get(crashKey(sessionId, viewKey))
  if (crash) {
    crash.blocked = false
  }
  if (entryUrl) {
    loadFailures.delete(entryUrl)
  }
  publish()
}

/** Why this chat can't run a view main offers. A second crash holds until a retry; after one crash
 *  a linked folder's next edit is tried. */
export function pluginChatViewProblem(
  sessionId: string,
  view: ReadyPluginChatView
): PluginChatViewProblem | null {
  const crash = crashes.get(crashKey(sessionId, view.viewKey))
  if (crash?.blocked && (crash.count > 1 || crash.entryUrl === view.view.entryUrl)) {
    return { reason: 'crashed', detail: crash.detail }
  }
  return loadFailures.get(view.view.entryUrl) ?? null
}

export function dismissPluginChatViewNotice(
  sessionId: string,
  notice: PluginChatViewNoticeState
): void {
  dismissed.add(noticeKey(sessionId, notice))
  publish()
}

/** Forgets what a chat dismissed once a view draws it, so a later failure is said again. */
export function forgetPluginChatViewDismissals(sessionId: string): void {
  for (const key of dismissed) {
    if (key.startsWith(`${sessionId}\0`)) {
      dismissed.delete(key)
    }
  }
}

export function isPluginChatViewNoticeDismissed(
  sessionId: string,
  notice: PluginChatViewNoticeState
): boolean {
  return dismissed.has(noticeKey(sessionId, notice))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const read = (): number => version

/** Re-renders the caller when a crash, a failed load or a dismissal changes. */
export function usePluginChatViewFailures(): number {
  return useSyncExternalStore(subscribe, read, read)
}
