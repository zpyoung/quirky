import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { ChatViewSurface } from './chat-view-contract'

export type ChatMountedSlot = {
  slotId: string
  surface: ChatViewSurface
  sessionId: string
  target: RuntimeClientTarget
  hasFocus(): boolean
}

const slots = new Map<string, ChatMountedSlot>()
const listeners = new Set<() => void>()
let snapshot: readonly ChatMountedSlot[] = []

function publish(): void {
  snapshot = [...slots.values()]
  for (const listener of listeners) {
    listener()
  }
}

/** Registers a slot until the returned function is called; a repeated slot id replaces its entry. */
export function registerChatSlot(slot: ChatMountedSlot): () => void {
  slots.set(slot.slotId, slot)
  publish()
  return () => {
    if (slots.get(slot.slotId) === slot) {
      slots.delete(slot.slotId)
      publish()
    }
  }
}

export function listMountedChatSlots(): readonly ChatMountedSlot[] {
  return snapshot
}

export function subscribeMountedChatSlots(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
