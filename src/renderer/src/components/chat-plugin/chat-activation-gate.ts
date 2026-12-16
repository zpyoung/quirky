import {
  getStructuredAgentSessionStatusFeed,
  structuredAgentSessionStatusFeedKey
} from '@/runtime/structured-agent-session-status-feed'
import {
  structuredAgentSessionSendOut,
  subscribeToStructuredAgentSessionPendingSends
} from '../native-chat/structured-agent-session-pending-sends'
import {
  listMountedChatSlots,
  subscribeMountedChatSlots,
  type ChatMountedSlot
} from './chat-mounted-slots'

function slotSettled(slot: ChatMountedSlot): boolean {
  if (structuredAgentSessionSendOut(slot.sessionId)) {
    return false
  }
  const feed = getStructuredAgentSessionStatusFeed(slot.target)
  const known = feed.getSnapshot().get(slot.sessionId)
  if (known) {
    // a null status means no turn has ever run, so a chat opened and never sent is settled
    return (
      (known.status === 'idle' || known.status === null) &&
      feed.getSessionObservation(slot.sessionId) === 'live'
    )
  }
  // a chat is created on the host at its first send, so a fresh tab has nothing running
  return feed.hasStatusSnapshot()
}

/**
 * Whether every mounted chat is idle with nothing in flight, so a view swap cannot interrupt a
 * turn or lose a send. A chat the connected host has not heard of yet, or one that has never run a turn, is settled; a feed that is
 * disconnected or has not delivered its snapshot, or a known chat it cannot verify, is not.
 */
export function chatSlotsSettled(): { settled: true } | { settled: false; waitingOn: string[] } {
  const waitingOn = new Set<string>()
  for (const slot of listMountedChatSlots()) {
    if (!slotSettled(slot)) {
      waitingOn.add(slot.sessionId)
    }
  }
  return waitingOn.size === 0 ? { settled: true } : { settled: false, waitingOn: [...waitingOn] }
}

/**
 * Calls `listener` whenever the answer of `chatSlotsSettled()` may have changed. Keeps the status
 * feeds of the mounted slots' hosts active, so a quiet feed is not mistaken for an unsettled chat.
 */
export function subscribeChatSlotsSettled(listener: () => void): () => void {
  let releases: (() => void)[] = []

  const bind = (): void => {
    const next: (() => void)[] = []
    const slots = listMountedChatSlots()
    const targets = new Map(
      slots.map((slot) => [structuredAgentSessionStatusFeedKey(slot.target), slot.target])
    )
    for (const target of targets.values()) {
      const feed = getStructuredAgentSessionStatusFeed(target)
      next.push(feed.activate(), feed.subscribe(listener))
    }
    for (const sessionId of new Set(slots.map((slot) => slot.sessionId))) {
      next.push(subscribeToStructuredAgentSessionPendingSends(sessionId, listener))
    }
    // old bindings go last so a feed shared with the new set never drops to zero activations
    const previous = releases
    releases = next
    for (const release of previous) {
      release()
    }
  }

  const unsubscribeSlots = subscribeMountedChatSlots(() => {
    bind()
    listener()
  })
  bind()

  return () => {
    unsubscribeSlots()
    for (const release of releases) {
      release()
    }
    releases = []
  }
}
