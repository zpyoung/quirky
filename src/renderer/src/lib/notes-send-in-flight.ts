import { useSyncExternalStore } from 'react'
import type { DiffCommentDeliverySnapshot } from '../../../shared/diff-comment-changes'

// Why: notes handed to a send leave the next send at once and come back only if that delivery
// fails, as a submitted composer clears and restores on error. Delivered notes are still removed
// by their owner; a hold lives only until its delivery settles.
const holds = new Map<unknown, number>()
const delivered = new Map<string, 'clearing' | 'cleared' | 'failed'>()
let deliveredKeyBytes = 0
const MAX_DELIVERED_KEY_BYTES = 2 * 1024 * 1024
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

function reportsDelivered(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'delivered' in result
    ? result.delivered === true
    : false
}

/** Takes `keys` out of the next send until `delivered` settles, whatever its result. A result that
 *  reports delivery also runs `onDelivered`, for a send whose own callback can no longer fire
 *  (a Retry of a failed new chat). */
export function holdNotesForSend(
  keys: readonly unknown[],
  delivered: Promise<unknown>,
  onDelivered?: () => void
): void {
  if (keys.length === 0) {
    return
  }
  // Registered before the release, so delivered notes are gone before they could show again.
  void delivered.then(
    (result) => {
      if (reportsDelivered(result)) {
        onDelivered?.()
      }
    },
    () => undefined
  )
  for (const key of keys) {
    holds.set(key, (holds.get(key) ?? 0) + 1)
  }
  changed()
  const release = (): void => {
    for (const key of keys) {
      const count = (holds.get(key) ?? 1) - 1
      if (count > 0) {
        holds.set(key, count)
      } else {
        holds.delete(key)
      }
    }
    changed()
  }
  void delivered.then(release, release)
}

export function isNoteInFlight(key: unknown): boolean {
  return holds.has(key)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getVersion(): number {
  return version
}

export function deliveredDiffCommentState(key: string) {
  return delivered.get(key)
}

export function recordDeliveredDiffComments<T extends DiffCommentDeliverySnapshot>(
  scope: string,
  notes: readonly T[],
  clear: (notes: readonly T[]) => Promise<boolean> | void,
  retry = false
): void {
  const clearing: T[] = []
  const keys: string[] = []
  for (const note of notes) {
    const key = diffCommentSendKey(note, scope)
    const state = delivered.get(key)
    if (retry ? state !== 'failed' : state !== undefined) {
      continue
    }
    if (!state) {
      deliveredKeyBytes += key.length * 2
    }
    delivered.set(key, 'clearing')
    keys.push(key)
    clearing.push(note)
  }
  if (!keys.length) {
    return
  }
  changed()
  const settle = (success: boolean): void => {
    for (const key of keys) {
      if (delivered.get(key) === 'clearing') {
        delivered.set(key, success ? 'cleared' : 'failed')
      }
    }
    if (deliveredKeyBytes > MAX_DELIVERED_KEY_BYTES) {
      for (const [key, state] of delivered) {
        if (state === 'cleared') {
          delivered.delete(key)
          deliveredKeyBytes -= key.length * 2
        }
        if (deliveredKeyBytes <= MAX_DELIVERED_KEY_BYTES) {
          break
        }
      }
    }
    changed()
  }
  try {
    void Promise.resolve(clear(clearing)).then(
      (result) => settle(result !== false),
      () => settle(false)
    )
  } catch {
    settle(false)
  }
}

/** Changes whenever a hold starts or ends, for memos that filter by `isNoteInFlight`. */
export function useNotesInFlightVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion)
}

/** A note's identity for delivery: an edit makes it a new pending note, as for its removal. */
export function diffCommentSendKey(note: DiffCommentDeliverySnapshot, scope?: string): string {
  return JSON.stringify([
    scope ?? null,
    note.id,
    note.body,
    note.filePath,
    note.lineNumber,
    note.startLine ?? null,
    note.selectedText ?? null,
    note.source ?? null
  ])
}

export function resetNotesInFlightForTests(): void {
  holds.clear()
  delivered.clear()
  deliveredKeyBytes = 0
  changed()
}
