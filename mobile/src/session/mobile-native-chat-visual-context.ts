import { createContext, type ReactNode } from 'react'
import type { NativeChatVisualDirective } from '../../../src/shared/native-chat-visual-directive'
import type { MarkdownExpandableRender } from '../components/mobile-markdown-blocks'

export type MobileNativeChatVisualRender = (
  directive: NativeChatVisualDirective,
  index: number
) => ReactNode

/**
 * How this transcript renders `::quirky-visual` lines, or null where it cannot (no structured chat or
 * no client). Rows read only this, so they never import the WebView frame themselves.
 */
export const MobileNativeChatVisualContext = createContext<MobileNativeChatVisualRender | null>(
  null
)

/**
 * How this transcript opens a code block, diagram or table full size, or null where it cannot.
 * Rows read only this, so the message graph never imports the full-size sheet's safe-area and
 * clipboard modules; the overlay owns that leaf.
 */
export const MobileNativeChatExpandableContext = createContext<MarkdownExpandableRender | null>(
  null
)
