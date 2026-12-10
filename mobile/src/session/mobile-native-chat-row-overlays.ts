import { createContext } from 'react'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'

export type MobileNativeChatViewedImage = { uri: string; label: string }
export type MobileNativeChatViewedAttachment = { path: string; name: string }

/** What the actions sheet says about a row above its actions, and the text its Copy writes when
 *  the row's own words are only a summary, as a peer card's are. */
export type MobileNativeChatMessageDetails = { title: string; message: string; copyText: string }

/** What a row opens over the chat. Held above the rows, so an open picture or actions sheet stays
 *  open while the row under it is replaced: a sent message's echo by its transcript row, or the
 *  streaming reply by the row it became. */
export type MobileNativeChatRowOverlays = {
  openImage: (image: MobileNativeChatViewedImage) => void
  openAttachment?: (file: MobileNativeChatViewedAttachment) => void
  openActions: (message: NativeChatMessage, details?: MobileNativeChatMessageDetails) => void
}

export const MobileNativeChatRowOverlaysContext = createContext<MobileNativeChatRowOverlays>({
  openImage: () => {},
  openActions: () => {}
})
