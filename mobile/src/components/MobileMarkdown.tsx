import { INLINE_TEXT_SELECTION } from './inline-text-selection'
import { memo, useContext, useMemo, type ReactNode } from 'react'
import { Text as NativeText, View } from 'react-native'
import { MARKDOWN_TONES, scaledMarkdownText, styles } from './mobile-markdown-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  renderBlocks,
  type MarkdownBlockContext,
  type MarkdownExpandableRender
} from './mobile-markdown-blocks'
import { MarkdownText } from './mobile-markdown-text'
import { MarkdownTextContext, type MarkdownTextSetup } from './mobile-markdown-text-setup'
import { useMobileMarkdownTree } from './use-mobile-markdown-tree'
import type { NativeChatVisualDirective } from '../../../src/shared/native-chat-visual-directive'
import type { MobileMarkdownChips, MobileMarkdownClaimRender } from './mobile-markdown-inline'
import type { GitHubAttachmentImageUrls } from '../../../src/shared/github/attachment-images'

type Props = {
  content?: string
  fallback?: string
  attachmentImageUrls?: GitHubAttachmentImageUrls
  /** Enables iOS range selection for native-chat transcript prose. */
  rangeSelectable?: boolean
  /** Forward long presses from interactive Android transcript spans to the message. */
  onLongPress?: () => void
  /** Multiplier for every text size. Defaults to 1; the chat view passes >1 so its prose reads
   *  larger than the compact base. */
  textScale?: number
  /** When provided, detected file paths and file-target hrefs render as tappable
   *  and invoke this with the path text (worktree-relative or absolute, with an
   *  optional :line(:col) suffix). Omitted on screens with no file viewer, where
   *  paths render as plain text (no behavior change). */
  onOpenFile?: (pathText: string) => void
  /** Native-chat assistant prose only: renders `::quirky-visual{...}` directive lines. Without it,
   *  a directive line is ordinary text. Must be referentially stable (this component is memoized). */
  renderImage?: (href: string, alt: string) => ReactNode
  renderVisual?: (directive: NativeChatVisualDirective, index: number) => ReactNode
  /** The avatar's prose only: draws claim markers. Without it, a marker is ordinary text. Must be
   *  referentially stable (this component is memoized). */
  renderClaim?: MobileMarkdownClaimRender
  /** Native-chat prose only: issue, pull request and commit mentions that resolved draw as chips.
   *  Without it they are ordinary text. Must be referentially stable (this component is memoized). */
  chips?: MobileMarkdownChips
  /** The text is still being appended to: markup its end leaves open is closed, as on desktop,
   *  and a diagram stays code until the text stops. */
  growing?: boolean
  /** The surface under the text: `userMessage` inside your own message's bubble. */
  tone?: keyof typeof MARKDOWN_TONES
  /** Full-size presentation for code blocks, diagrams and tables, injected by the owning
   *  route (native-chat prose). Without it they render inline only. Must be referentially
   *  stable (this component is memoized). */
  renderExpandable?: MarkdownExpandableRender
}

function MobileMarkdownContent({
  content,
  fallback = '',
  attachmentImageUrls,
  rangeSelectable = false,
  textScale = 1,
  onOpenFile,
  renderVisual,
  renderImage,
  renderClaim,
  chips,
  growing = false,
  tone: toneName = 'default',
  renderExpandable
}: Props) {
  useMobileColorScheme()
  // Interactive children own their touches and must forward the row action.
  const setup = useContext(MarkdownTextContext)
  const text = content?.trim() ?? ''
  const { root, directives } = useMobileMarkdownTree(text, renderVisual !== undefined, growing)
  if (!text) {
    return fallback ? (
      <MarkdownText selectable={rangeSelectable} style={styles.paragraph}>
        {fallback}
      </MarkdownText>
    ) : null
  }
  const tone = MARKDOWN_TONES[toneName]
  const ctx: MarkdownBlockContext = {
    growing,
    onOpenFile,
    tone,
    textScale,
    // Zoomed list text has read a size above the sheet's since it first scaled; kept as it was.
    listText: [
      styles.listText,
      scaledMarkdownText({ fontSize: 14, lineHeight: 20 }, textScale),
      tone.text
    ],
    rowLongPress: setup.androidTranscript ? setup.onLongPress : undefined,
    directives,
    renderVisual,
    renderImage,
    attachmentImageUrls,
    ...(renderClaim ? { renderClaim } : {}),
    ...(chips ? { chips } : {}),
    mermaidOccurrences: new Map(),
    ...(renderExpandable ? { renderExpandable } : {})
  }
  // Native-chat range selection is set on each block; nested inline spans inherit it.
  return (
    <View style={styles.root}>
      {renderBlocks(root.children, ctx, {
        style: [styles.paragraph, scaledMarkdownText(styles.paragraph, textScale), tone.text],
        selectable: rangeSelectable
      })}
    </View>
  )
}

function MobileMarkdownInner(props: Props): React.JSX.Element | null {
  const { rangeSelectable = false, onLongPress } = props
  // Other Markdown surfaces retain their existing selection behavior.
  const androidTranscript = rangeSelectable && !INLINE_TEXT_SELECTION
  const setup = useMemo<MarkdownTextSetup>(
    () => ({
      TextComponent: NativeText,
      androidTranscript,
      ...(onLongPress ? { onLongPress } : {})
    }),
    [rangeSelectable, androidTranscript, onLongPress]
  )
  return (
    <MarkdownTextContext.Provider value={setup}>
      <MobileMarkdownContent {...props} />
    </MarkdownTextContext.Provider>
  )
}

export const MobileMarkdown = memo(MobileMarkdownInner)
