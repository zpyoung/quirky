import { createContext, useContext } from 'react'
import { Image, Pressable, Text } from 'react-native'
import { INLINE_TEXT_SELECTION } from '../components/inline-text-selection'
import { MobileMarkdown } from '../components/MobileMarkdown'
import { MobileMarkdownFullSize } from '../components/MobileMarkdownFullSize'
import type { MarkdownExpandableRender } from '../components/mobile-markdown-blocks'
import {
  withoutPendingClaimMarkerTail,
  type MobileMarkdownClaimRender
} from '../components/mobile-markdown-inline'
import {
  useMobileMarkdownChips,
  type MobileMarkdownChipAssets
} from '../components/mobile-markdown-chip-targets'
import { isImageRefBlock, isTextBlock } from '../../../src/shared/native-chat-types'
import type {
  NativeChatBlock,
  NativeChatImageRefBlock
} from '../../../src/shared/native-chat-types'
import {
  AGENT_SESSION_HOST_STATUS_COPY,
  isAgentSessionHostStatusPresentation
} from '../../../src/shared/agent-session-host-status-rows'
import { withoutPendingNativeChatVisualDirectiveTail } from '../../../src/shared/native-chat-visual-directive'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import {
  chatFileReferences,
  chatStoredFileName
} from '../../../src/shared/native-chat-file-attachments'
import { isRenderableImageUri } from './mobile-native-chat-image-preview'
import {
  CHAT_PROSE_SCALE,
  scaledType,
  styles,
  TEXT_SIZE
} from './mobile-native-chat-message-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { MobileNativeChatVisualRender } from './mobile-native-chat-visual-context'

/** Chat prose owns full-size expansion: code, diagrams and tables open in the modal sheet. */
const renderChatExpandable: MarkdownExpandableRender = (args) => (
  <MobileMarkdownFullSize
    title={args.title}
    copyText={args.copyText}
    expandLabel={args.expandLabel}
    keepMounted={args.keepMounted}
    renderFull={args.renderFull}
  >
    {args.children}
  </MobileMarkdownFullSize>
)
/** Verified-chip assets for this chat's workspace, provided by the overlay; an explicit
 *  `chipAssets` prop on a leaf wins. Null where no opener exists, so mentions stay plain text. */
export const MobileNativeChatChipAssetsContext = createContext<MobileMarkdownChipAssets | null>(
  null
)

export function Prose({
  block,
  text,
  userMessage,
  tone,
  fontScale,
  onOpenFile,
  onLongPress,
  chipAssets: chipAssetsProp,
  renderVisual,
  renderClaim,
  growing = false,
  revealing = false
}: {
  block: NativeChatBlock
  text: string
  userMessage?: boolean
  /** Interim prose on a turn's rail reads quieter than the answer. */
  tone?: 'rail'
  fontScale: number
  /** Assistant prose of a structured chat only. */
  renderVisual?: MobileNativeChatVisualRender
  /** The avatar's replies only: draws their claim markers. */
  renderClaim?: MobileMarkdownClaimRender
  /** The reply may still be growing: a directive still being typed at its tail is held back. */
  growing?: boolean
  revealing?: boolean
  onOpenFile?: (relativePath: string) => void
  /** Android only: routes a long press on a link span to the row's actions sheet. */
  onLongPress?: () => void
  /** Verified issue, pull request and commit mentions draw as chips and open through this;
   *  without it they stay plain text. Assistant prose only. */
  chipAssets?: MobileMarkdownChipAssets
}): React.JSX.Element | null {
  useMobileColorScheme()
  const { openAttachment } = useContext(MobileNativeChatRowOverlaysContext)
  const contextChipAssets = useContext(MobileNativeChatChipAssetsContext)
  const chipAssets = chipAssetsProp ?? contextChipAssets ?? undefined
  const chips = useMobileMarkdownChips(text, chipAssets, !userMessage && !growing && !revealing)
  if (isTextBlock(block)) {
    // A host line standing in for a message too large to send, on the person's own row.
    if (isAgentSessionHostStatusPresentation(block.presentation)) {
      return (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.hostNotice, scaledType(TEXT_SIZE, fontScale)]}
        >
          {AGENT_SESSION_HOST_STATUS_COPY[block.presentation]}
        </Text>
      )
    }
    if (userMessage) {
      const files = openAttachment ? chatFileReferences(text) : []
      let offset = 0
      let words = ''
      for (const file of files) {
        words += text.slice(offset, file.from)
        offset = file.to
      }
      words += text.slice(offset)
      return (
        <>
          {words.trim() ? (
            <MobileMarkdown
              content={words}
              tone="userMessage"
              rangeSelectable
              textScale={CHAT_PROSE_SCALE * fontScale}
              onOpenFile={onOpenFile}
              onLongPress={onLongPress}
            />
          ) : null}
          {files.map((file) => (
            <Pressable
              key={file.from}
              onPress={() => openAttachment?.(file)}
              onLongPress={onLongPress}
              accessibilityRole="button"
              accessibilityLabel={`Preview ${file.name}`}
              hitSlop={6}
            >
              <Text style={[styles.userScreenContext, scaledType(TEXT_SIZE, fontScale)]}>
                ↗ {file.name}
              </Text>
            </Pressable>
          ))}
        </>
      )
    }
    const pending = growing || revealing
    const settled =
      renderVisual && pending ? withoutPendingNativeChatVisualDirectiveTail(text) : text
    return (
      <MobileMarkdown
        content={renderClaim && pending ? withoutPendingClaimMarkerTail(settled) : settled}
        growing={revealing}
        tone={tone}
        renderVisual={renderVisual}
        renderClaim={renderClaim}
        rangeSelectable
        textScale={CHAT_PROSE_SCALE * fontScale}
        onOpenFile={onOpenFile}
        onLongPress={onLongPress}
        chips={chips}
        renderExpandable={renderChatExpandable}
      />
    )
  }
  if (isImageRefBlock(block)) {
    return <ImageAttachment block={block} fontScale={fontScale} onLongPress={onLongPress} />
  }
  return null
}

/** A local preview (composer echo) or real URL draws as a thumbnail that opens full size; a bare
 *  host path (not loadable on the device) falls back to a text placeholder. */
function ImageAttachment({
  block,
  fontScale,
  onLongPress
}: {
  block: NativeChatImageRefBlock
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  useMobileColorScheme()
  const { openImage, openAttachment } = useContext(MobileNativeChatRowOverlaysContext)
  const uri = block.url ?? block.path
  const label = block.alt ?? 'Attached image'
  if (!isRenderableImageUri(uri)) {
    const name = block.path ? chatStoredFileName(block.path) : undefined
    if (name && openAttachment && block.path) {
      const file = { path: block.path, name }
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Preview ${name}`}
          onPress={() => openAttachment(file)}
          onLongPress={onLongPress}
        >
          <Text style={[styles.imageRef, { fontSize: TEXT_SIZE * fontScale }]}>🖼 {name}</Text>
        </Pressable>
      )
    }
    return (
      <Text style={[styles.imageRef, { fontSize: TEXT_SIZE * fontScale }]}>
        🖼 {block.alt ?? block.path ?? block.url ?? 'image'}
      </Text>
    )
  }
  return (
    <Pressable
      onPress={() => openImage({ uri, label })}
      onLongPress={onLongPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint="Opens the image full size"
    >
      <Image source={{ uri }} style={styles.imageThumb} resizeMode="contain" />
    </Pressable>
  )
}
