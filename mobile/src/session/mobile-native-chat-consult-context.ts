import { createContext } from 'react'
import type { MobileConsultActions } from './mobile-native-chat-consult-actions'

/** What a chat's consult rows act through. Absent where the host serves no consults, which leaves
 *  every consult row as history. */
export type MobileNativeChatConsult = {
  actions: MobileConsultActions
  /** The lead as rows name it: "asked by Claude Code", "Side with Claude Code". */
  leadLabel: string
  /** Opens a peer's session as a chat tab; null where this screen can't switch tabs. */
  openPeerSession: ((peerSessionId: string, peerName: string) => void) | null
  /** Shows why a call didn't go through, where the chat shows a failed send. */
  reportError: (message: string) => void
}

export const MobileNativeChatConsultContext = createContext<MobileNativeChatConsult | null>(null)
