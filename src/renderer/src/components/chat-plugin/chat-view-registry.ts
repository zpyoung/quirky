import { useSyncExternalStore } from 'react'
import type {
  ChatReleaseApi,
  ChatReleaseRef
} from '../../../../shared/chat-plugin/chat-release-status'
import { chatViewModule as bundledChatViewModule } from '../chat/chat-view-entry'
import type { ChatViewModule, ChatViewSurface } from './chat-view-contract'

export type ChatViewSelection =
  | { kind: 'loading' }
  | { kind: 'view'; module: ChatViewModule; release: ChatReleaseRef | 'bundled' }

type ChatViewRollbackNotice = { failed: ChatReleaseRef; restored: ChatReleaseRef | 'bundled' }

type RegistryState = {
  active: ChatViewSelection
  avatarOverride: ChatViewSelection | null
  rollback: ChatViewRollbackNotice | null
}

function isChatReleaseApi(value: unknown): value is ChatReleaseApi {
  return (
    typeof value === 'object' &&
    value !== null &&
    'reportFailure' in value &&
    typeof value.reportFailure === 'function'
  )
}

/** The preload bridge, or null in the web client and in a window without it. */
export function readChatReleaseApi(): ChatReleaseApi | null {
  if (typeof window === 'undefined') {
    return null
  }
  const api: unknown = window.api
  if (typeof api !== 'object' || api === null || !('chatRelease' in api)) {
    return null
  }
  return isChatReleaseApi(api.chatRelease) ? api.chatRelease : null
}

const BUNDLED_SELECTION: ChatViewSelection = {
  kind: 'view',
  module: bundledChatViewModule,
  release: 'bundled'
}

let state: RegistryState = {
  active: readChatReleaseApi() ? { kind: 'loading' } : BUNDLED_SELECTION,
  avatarOverride: null,
  rollback: null
}
const listeners = new Set<() => void>()

function setState(next: RegistryState): void {
  state = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** What `surface` renders; the avatar follows its override when one is set, tabs never do. */
export function useChatViewSelection(surface: ChatViewSurface): ChatViewSelection {
  const read = (): ChatViewSelection =>
    surface === 'avatar' && state.avatarOverride ? state.avatarOverride : state.active
  return useSyncExternalStore(subscribe, read, read)
}

export function setActiveChatView(
  module: ChatViewModule,
  release: ChatReleaseRef | 'bundled'
): void {
  setState({ ...state, active: { kind: 'view', module, release } })
}

/** Restores the bundled view, whatever the registry held before. */
export function setBundledChatView(): void {
  setState({ ...state, active: BUNDLED_SELECTION })
}

export function setAvatarChatViewOverride(
  entry: { module: ChatViewModule; release: ChatReleaseRef } | null
): void {
  setState({
    ...state,
    avatarOverride: entry ? { kind: 'view', module: entry.module, release: entry.release } : null
  })
}

/** Leaves `loading` for the bundled view; a view already chosen stays. */
export function resolveChatViewLoading(): void {
  if (state.active.kind === 'loading') {
    setState({ ...state, active: BUNDLED_SELECTION })
  }
}

export function noteChatViewRollback(
  failed: ChatReleaseRef,
  restored: ChatReleaseRef | 'bundled'
): void {
  setState({ ...state, rollback: { failed, restored } })
}

/** Clears the rollback notice: on dismiss, and once a later activation is confirmed. */
export function dismissChatViewRollbackNotice(): void {
  if (state.rollback) {
    setState({ ...state, rollback: null })
  }
}

export function useChatViewRollbackNotice(): ChatViewRollbackNotice | null {
  return useSyncExternalStore(
    subscribe,
    () => state.rollback,
    () => state.rollback
  )
}
