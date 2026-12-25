import { useEffect, useSyncExternalStore, type SetStateAction } from 'react'
import type { MobileNativeChatLaunchDraftSeed } from './use-mobile-native-chat-launch-draft-seed'
import type { DeviceDraft } from '../device-store/device-draft'
import {
  createChatDraftStorage,
  NO_CHAT_OUTBOX,
  type MobileChatOutboxMessage
} from './mobile-native-chat-outbox'

// Text and its edit revision outlive the screen, including callbacks from an older mount.
type Draft = { text: string; editGeneration: number }

const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()
const outboxes = new Map<string, readonly MobileChatOutboxMessage[]>()
const storage = new Map<string, DeviceDraft>()
// Refuses late callbacks until the chat is shown again; a reopened chat keeps its key.
const closed = new Set<string>()
// Saved copies older than a close, which must stay gone even after the chat reopens.
const discarded = new Set<string>()

function publish(): void {
  for (const listener of listeners) {
    listener()
  }
}

function storageFor(key: string) {
  const existing = storage.get(key)
  if (existing) {
    return existing
  }
  const initial = drafts.get(key)
  const row = createChatDraftStorage(key, {
    snapshot: () => {
      const text = drafts.get(key)?.text ?? ''
      const outbox = outboxes.get(key)
      return text || outbox?.length ? { text, outbox: outbox ? [...outbox] : undefined } : null
    },
    restore: (saved) => {
      if (discarded.has(key)) {
        return
      }
      const current = drafts.get(key)
      const launchSeed = mobileNativeChatLaunchDraftSeeds.get(key)
      if (
        current === initial ||
        (current?.editGeneration === 1 && current.text === launchSeed?.text)
      ) {
        drafts.set(key, { text: saved.text, editGeneration: (current?.editGeneration ?? 0) + 1 })
      }
      if (saved.outbox?.length) {
        const currentOutbox = outboxes.get(key) ?? NO_CHAT_OUTBOX
        const restored = saved.outbox.map((entry) =>
          entry.state === 'waiting' ? { ...entry, state: 'paused' as const } : entry
        )
        outboxes.set(key, [...restored, ...currentOutbox])
      }
      publish()
    }
  })
  storage.set(key, row)
  return row
}

export function readChatOutbox(key: string): readonly MobileChatOutboxMessage[] {
  return closed.has(key) ? NO_CHAT_OUTBOX : (outboxes.get(key) ?? NO_CHAT_OUTBOX)
}

export function useChatOutbox(key: string | null): readonly MobileChatOutboxMessage[] {
  const read = () => (key ? readChatOutbox(key) : NO_CHAT_OUTBOX)
  return useSyncExternalStore(subscribe, read, read)
}

export function editChatOutbox(
  key: string,
  edit: (messages: readonly MobileChatOutboxMessage[]) => readonly MobileChatOutboxMessage[]
): void {
  if (closed.has(key)) {
    return
  }
  const row = storageFor(key)
  outboxes.set(key, edit(readChatOutbox(key)))
  row.save()
  publish()
}

export function flushChatDraft(key: string): Promise<boolean> {
  return storageFor(key).flush()
}

export function discardClosedChatDraft(key: string): void {
  closed.add(key)
  discarded.add(key)
  drafts.delete(key)
  outboxes.delete(key)
  mobileNativeChatLaunchDraftSeeds.delete(key)
  publish()
  void flushChatDraft(key)
}

// Seeded launch-context text per scope; null marks a permanent decline so a
// cleared composer never resurrects the prefill, even after leaving the screen.
export const mobileNativeChatLaunchDraftSeeds = new Map<
  string,
  MobileNativeChatLaunchDraftSeed | null
>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function writeDraft(draftKey: string, update: SetStateAction<string>, userEdit: boolean): boolean {
  if (closed.has(draftKey)) {
    return false
  }
  const current = drafts.get(draftKey)
  const text = current?.text ?? ''
  const next = typeof update === 'function' ? update(text) : update
  if (next === text && !userEdit) {
    return true
  }
  const row = storageFor(draftKey)
  drafts.set(draftKey, { text: next, editGeneration: (current?.editGeneration ?? 0) + 1 })
  row.save()
  if (next !== text) {
    publish()
  }
  return true
}

export function setMobileNativeChatDraftText(
  draftKey: string,
  update: SetStateAction<string>
): void {
  writeDraft(draftKey, update, false)
}

/** False when the chat is closed and the edit was dropped. */
export function editMobileNativeChatDraft(
  draftKey: string,
  update: SetStateAction<string>
): boolean {
  return writeDraft(draftKey, update, true)
}

export function readMobileNativeChatDraftEditGeneration(draftKey: string): number {
  return drafts.get(draftKey)?.editGeneration ?? 0
}

export function clearMobileNativeChatDraftForSend(
  draftKey: string,
  editGeneration: number,
  text: string
): void {
  const current = drafts.get(draftKey)
  if ((current?.editGeneration ?? 0) === editGeneration && (current?.text ?? '') === text) {
    setMobileNativeChatDraftText(draftKey, '')
  }
}

export function useMobileNativeChatDraft(draftKey: string | null): string {
  useEffect(() => {
    if (draftKey) {
      closed.delete(draftKey)
      void storageFor(draftKey).load()
    }
  }, [draftKey])
  const read = (): string => (draftKey ? (drafts.get(draftKey)?.text ?? '') : '')
  return useSyncExternalStore(subscribe, read, read)
}

export function resetMobileNativeChatDraftStoreForTests(): void {
  drafts.clear()
  outboxes.clear()
  closed.clear()
  discarded.clear()
  storage.clear()
  mobileNativeChatLaunchDraftSeeds.clear()
}
