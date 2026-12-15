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
  const feed = getStructuredAgentSessionStatusFeed(slot.target)
  return (
    feed.getSnapshot().get(slot.sessionId)?.status === 'idle' &&
    feed.getSessionObservation(slot.sessionId) === 'live' &&
    !structuredAgentSessionSendOut(slot.sessionId)
  )
}

/**
 * Whether every mounted chat is idle with nothing in flight, so a view swap cannot interrupt a
 * turn or lose a send. Unknown host status counts as not settled.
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
