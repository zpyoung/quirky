import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import type { AgentSessionReadPositionReply } from '../../../../shared/agent-session-read-position'
import {
  NO_NATIVE_CHAT_UNREAD_ANCHOR,
  NativeChatReadTracker,
  nativeChatReadReplies,
  nativeChatRepliesSeen,
  nativeChatUnreadItemId,
  type NativeChatReadWindow,
  type NativeChatReplyEnd,
  type NativeChatUnreadAnchor
} from '../../../../shared/native-chat-read-tracker'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  markStructuredAgentSessionRead,
  readStructuredAgentSessionReadPosition
} from '@/runtime/structured-agent-session-client'
import { subscribeRuntimeHostContactRegained } from '@/runtime/runtime-host-contact-regained'
import { subscribeLocalRuntimeCapabilitiesKnown } from '@/runtime/local-runtime-capabilities'

/** Whether the owner can be reading this chat: the window is shown, and the list is laid out and
 *  not behind a sheet. */
function readerInForeground(scroller: HTMLElement): boolean {
  return (
    document.visibilityState === 'visible' &&
    scroller.isConnected &&
    scroller.getClientRects().length > 0 &&
    scroller.closest('[inert]') === null
  )
}

/** Where each loaded reply's bubble ends on screen; the last bubble of a reply is its end. */
function replyEnds(scroller: HTMLElement, replyIds: ReadonlySet<string>): NativeChatReplyEnd[] {
  const last = new Map<string, Element>()
  for (const element of scroller.querySelectorAll('[data-chat-reply-item]')) {
    const itemId = element.getAttribute('data-chat-reply-item')
    if (itemId !== null && replyIds.has(itemId)) {
      last.set(itemId, element.querySelector('[data-chat-bubble]') ?? element)
    }
  }
  return Array.from(last, ([itemId, element]) => ({
    itemId,
    bottom: element.getBoundingClientRect().bottom
  }))
}

/**
 * The owner's last seen reply in a desktop chat. Reads the owning host's saved place when the chat
 * opens and only then starts writing; returns the reply the unread line sits above for this visit,
 * or null. Advances the host's place as the foreground reader brings each reply's end into view,
 * and sends what waits when the chat is hidden or left; drops it when the journal epoch is
 * replaced. A read that fails, its capability probe included, is asked again when contact with a
 * server's host returns, or when the local runtime reports its capabilities, for the same session
 * and epoch only. A host that answered it predates read positions gets no line and no writes.
 */
export function useChatReadPosition({
  target,
  sessionId,
  epoch,
  journalItems,
  hasOlder,
  scroller
}: {
  target: RuntimeClientTarget
  sessionId: string
  epoch: string | null
  journalItems: readonly AgentJournalRenderItem[]
  hasOlder: boolean
  scroller: RefObject<HTMLElement | null>
}): string | null {
  const [anchor, setAnchor] = useState<NativeChatUnreadAnchor>(NO_NATIVE_CHAT_UNREAD_ANCHOR)
  const tracker = useRef<NativeChatReadTracker | null>(null)
  const replies = useMemo(() => nativeChatReadReplies(journalItems), [journalItems])
  const readWindow = useMemo<NativeChatReadWindow>(
    () => ({ replies, complete: !hasOlder }),
    [hasOlder, replies]
  )
  const sample = useEffectEvent((): void => {
    const element = scroller.current
    const current = tracker.current
    if (!element || !current) {
      return
    }
    const box = element.getBoundingClientRect()
    const ids = new Set(readWindow.replies.map((reply) => reply.itemId))
    current.see(
      nativeChatRepliesSeen(
        readerInForeground(element),
        { top: box.top, bottom: box.bottom },
        replyEnds(element, ids)
      )
    )
  })
  const begin = useEffectEvent(
    (
      opened: AgentSessionReadPositionReply | null,
      visitEpoch: string,
      host: RuntimeClientTarget
    ) => {
      const next = new NativeChatReadTracker({
        epoch: visitEpoch,
        opened,
        write: (position) => markStructuredAgentSessionRead(host, sessionId, position),
        onAnchor: setAnchor
      })
      tracker.current = next
      next.setWindow(readWindow)
      sample()
    }
  )
  const currentTarget = useEffectEvent(() => target)
  const targetKey = target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
  const currentVisit = useEffectEvent(() => ({ epoch, sessionId, targetKey }))

  useEffect(() => {
    if (epoch === null) {
      return
    }
    let open = true
    let reading = false
    const host = currentTarget()
    const read = (): void => {
      if (reading || tracker.current) {
        return
      }
      reading = true
      void readStructuredAgentSessionReadPosition(host, sessionId)
        .then((opened) => {
          if (open && !tracker.current) {
            begin(opened, epoch, host)
          }
        })
        .catch(() => {
          // no line and no writes until contact with the host returns and it can be asked again
        })
        .finally(() => {
          reading = false
        })
    }
    read()
    const stopListening =
      host.kind === 'environment'
        ? subscribeRuntimeHostContactRegained(host.environmentId, () => {
            if (!open) {
              return
            }
            if (tracker.current) {
              tracker.current.flush()
            } else {
              read()
            }
          })
        : subscribeLocalRuntimeCapabilitiesKnown(() => {
            if (open) {
              read()
            }
          })
    return () => {
      open = false
      stopListening()
      const next = currentVisit()
      // what waits belongs to the replaced epoch, which the host may no longer keep or take
      if (next.sessionId === sessionId && next.targetKey === targetKey && next.epoch !== epoch) {
        tracker.current?.discard()
      } else {
        tracker.current?.close()
      }
      tracker.current = null
      setAnchor(NO_NATIVE_CHAT_UNREAD_ANCHOR)
    }
  }, [epoch, sessionId, targetKey])

  useEffect(() => {
    tracker.current?.setWindow(readWindow)
    const frame = requestAnimationFrame(() => sample())
    return () => cancelAnimationFrame(frame)
  }, [readWindow])

  useEffect(() => {
    const element = scroller.current
    if (!element) {
      return
    }
    let frame: number | null = null
    const look = (): void => {
      frame ??= requestAnimationFrame(() => {
        frame = null
        sample()
      })
    }
    const away = (): void => {
      if (document.visibilityState === 'hidden') {
        tracker.current?.flush()
      } else {
        look()
      }
    }
    const leave = (): void => tracker.current?.flush()
    // a tab switch hides the list without unmounting it: send what waits, and look again on return
    const shown =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => (entry?.isIntersecting ? look() : leave()))
    shown?.observe(element)
    element.addEventListener('scroll', look, { passive: true })
    globalThis.addEventListener('resize', look)
    globalThis.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', away)
    return () => {
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
      shown?.disconnect()
      element.removeEventListener('scroll', look)
      globalThis.removeEventListener('resize', look)
      globalThis.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', away)
    }
  }, [scroller])

  return nativeChatUnreadItemId(anchor)
}
