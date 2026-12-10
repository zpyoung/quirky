import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { ChatAttachment } from './chat-attachment-reader'

export type ChatMediaEntry = {
  name: string
  file?: ChatAttachment
  resolveImage?: () => Promise<string | null>
  image: boolean
  draftImageId?: string
}

export type ChatAnnotationDestination = {
  add: (file: {
    name: string
    pngBase64: string
    notes: string
    replaceId?: string
  }) => Promise<void>
  getOffset: () => number
}

export type ChatMediaGallery = {
  register: (trigger: HTMLElement, entry: ChatMediaEntry) => () => void
  open: (trigger: HTMLElement, entry: ChatMediaEntry) => void
  registerDestination: (destination: ChatAnnotationDestination) => () => void
}

export const ChatMediaGalleryContext = createContext<ChatMediaGallery | null>(null)
export const ChatMediaGallerySettledContext = createContext(true)

export function useChatMediaTrigger(entry: ChatMediaEntry) {
  const gallery = useContext(ChatMediaGalleryContext)
  const settled = useContext(ChatMediaGallerySettledContext)
  const trigger = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (gallery && settled && entry.image && entry.draftImageId === undefined && trigger.current) {
      return gallery.register(trigger.current, entry)
    }
    return undefined
  }, [entry, gallery, settled])
  return { trigger, gallery }
}

export type CapturedChatMedia = { trigger: HTMLElement; entry: ChatMediaEntry }

export function captureChatMedia(
  clicked: HTMLElement,
  entry: ChatMediaEntry,
  records: WeakMap<Element, ChatMediaEntry>
): CapturedChatMedia[] {
  const root = clicked.closest('[data-chat-media-transcript]')
  if (!root || !entry.image || entry.draftImageId !== undefined || !records.has(clicked)) {
    return [{ trigger: clicked, entry }]
  }
  const viewport = root.parentElement?.getBoundingClientRect()
  const entries: CapturedChatMedia[] = []
  for (const trigger of root.querySelectorAll<HTMLElement>('[data-chat-media-image]')) {
    const candidate = records.get(trigger)
    if (trigger === clicked) {
      entries.push({ trigger, entry })
    } else if (
      candidate &&
      !trigger.closest('[inert],[hidden]') &&
      trigger.getClientRects().length > 0
    ) {
      const bounds = trigger.getBoundingClientRect()
      if (
        !viewport ||
        (bounds.bottom >= viewport.top - viewport.height &&
          bounds.top <= viewport.bottom + viewport.height)
      ) {
        entries.push({ trigger, entry: candidate })
      }
    }
  }
  return entries.length > 0 ? entries : [{ trigger: clicked, entry }]
}
