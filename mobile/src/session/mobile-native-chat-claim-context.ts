import { createContext } from 'react'
import type { MobileMarkdownClaimRender } from '../components/mobile-markdown-inline'

/** The claim renderer for one message's prose, by message id; undefined leaves its markers as text. */
export type MobileNativeChatClaimRenders = (
  messageId: string
) => MobileMarkdownClaimRender | undefined

/**
 * How this transcript draws claim markers, or null in every chat but the avatar's, whose markers
 * stay ordinary text.
 */
export const MobileNativeChatClaimContext = createContext<MobileNativeChatClaimRenders | null>(null)
