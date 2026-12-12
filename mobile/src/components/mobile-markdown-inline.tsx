import type { PhrasingContent } from 'mdast'
import { Fragment, type ReactNode } from 'react'
import type { TextProps } from 'react-native'
import { colors } from '../theme/mobile-theme'
import { MobileMarkdownMath } from './MobileMarkdownMath'
import { openExternalLink } from '../platform/external-link'
import {
  detectChatFilePathSegments,
  isFilePathCodeSpan,
  normalizeFilePath
} from './markdown-file-path-detection'
import { routeMarkdownHref } from './markdown-href-routing'
import { styles, type MarkdownTone } from './mobile-markdown-styles'
import { MarkdownText } from './mobile-markdown-text'
import { MobileMarkdownChip } from './MobileMarkdownChip'
import {
  scanNativeChatChips,
  type NativeChatChipTarget
} from '../../../src/shared/native-chat-chip-scan'
import { plainText } from './mobile-markdown-tree'
import {
  findClaimMarkers,
  type AvatarClaimMarker
} from '../../../src/shared/avatar/avatar-envelopes'

/** The spaces before a claim marker and the punctuation right after it, taken out of the prose. */
export type ClaimMarkerEdges = { before: string; after: string }

/**
 * Draws one claim marker in prose. A drawn chip shows `before` and keeps `after` on its line; a
 * marker left out still shows `after`, so the prose reads as if the marker was never there.
 */
export type MobileMarkdownClaimRender = (
  marker: AvatarClaimMarker,
  key: string,
  edges: ClaimMarkerEdges
) => ReactNode

const TRAILING_SPACE = /[ \t]+$/
const LEADING_PUNCTUATION = /^[.,;:!?)\]]+/

/** Growing prose without a claim marker still being typed at its end, so it never shows half-made. */
export function withoutPendingClaimMarkerTail(text: string): string {
  return text.replace(/\[\[[a-z]*(?::[A-Za-z0-9_-]*\]?)?$/, '')
}

/**
 * Issue, pull request and commit chips for one message. A mention draws as a chip only once
 * `isResolved` says it exists and can open here; until then, and when it never resolves, it is text.
 * Paths stay with `onOpenFile`.
 */
export type MobileMarkdownChips = {
  isResolved(target: NativeChatChipTarget): boolean
  open(target: NativeChatChipTarget): void
}

export type MarkdownInlineContext = {
  /** When provided, detected file paths and file-target hrefs render as tappable and invoke
   *  this with the path text; without it, paths render as plain text. */
  onOpenFile?: (pathText: string) => void
  tone: MarkdownTone
  textScale: number
  /** Set where prose may cite claims: `[[checked:<id>]]` and `[[relayed:<id>]]` draw through it. */
  renderClaim?: MobileMarkdownClaimRender
  chips?: MobileMarkdownChips
}

type SpanStyle = TextProps['style']

// Web/mail hrefs open the system handler; file-target hrefs (file: URIs and
// scheme-less paths — the entire desktop file-link contract) go to onOpenFile.
export function openMarkdownHref(href: string, onOpenFile?: (pathText: string) => void): void {
  const route = routeMarkdownHref(href)
  if (route.kind === 'web') {
    // The seam, not react-native's `Linking`: this module is in the tasks page closure, and inside
    // the shell's WebView `openURL` resolves without opening anything.
    openExternalLink(route.url)
    return
  }
  if (route.kind === 'file' && onOpenFile) {
    onOpenFile(route.pathText)
  }
}

// A plain text run, with resolved issue, pull request and commit chips split out first.
function renderTextRun(
  text: string,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  const chips = ctx.chips
  // every kind is scanned so a path that contains an issue key stays one path
  const spans = chips
    ? scanNativeChatChips(text).filter(
        (span) => span.target.kind !== 'path' && chips.isResolved(span.target)
      )
    : []
  if (!chips || spans.length === 0) {
    return renderPathRun(text, key, ctx, outer)
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [index, span] of spans.entries()) {
    if (span.start > cursor) {
      parts.push(renderPathRun(text.slice(cursor, span.start), `${key}:r${index}`, ctx, outer))
    }
    parts.push(
      <MobileMarkdownChip
        key={`${key}:k${index}`}
        text={span.text}
        target={span.target}
        tone={ctx.tone}
        textScale={ctx.textScale}
        outer={outer}
        onOpen={(target) => chips.open(target)}
      />
    )
    cursor = span.end
  }
  if (cursor < text.length) {
    parts.push(renderPathRun(text.slice(cursor), `${key}:r${spans.length}`, ctx, outer))
  }
  return parts.map((part, index) => <Fragment key={`${key}:s${index}`}>{part}</Fragment>)
}

// A plain text run, with tappable file paths split out when onOpenFile is provided.
function renderPathRun(
  text: string,
  key: string,
  { onOpenFile, tone }: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  if (!onOpenFile) {
    return text
  }
  const segments = detectChatFilePathSegments(text)
  if (segments.length === 1 && segments[0]!.type === 'text') {
    return text
  }
  return segments.map((segment, segmentIndex) =>
    segment.type === 'file' ? (
      <MarkdownText
        key={`${key}:${segmentIndex}`}
        style={[outer, styles.link, tone.link]}
        onPress={() => onOpenFile(segment.path)}
      >
        {segment.value}
      </MarkdownText>
    ) : (
      <Fragment key={`${key}:${segmentIndex}`}>{segment.value}</Fragment>
    )
  )
}

function renderClaimedTextRun(
  text: string,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  const markers = ctx.renderClaim ? findClaimMarkers(text) : []
  if (!ctx.renderClaim || markers.length === 0) {
    return renderTextRun(text, key, ctx, outer)
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (const [index, marker] of markers.entries()) {
    const preceding = text.slice(cursor, marker.index)
    const before = TRAILING_SPACE.exec(preceding)?.[0] ?? ''
    const end = marker.index + marker.length
    const next = markers[index + 1]?.index ?? text.length
    const after = LEADING_PUNCTUATION.exec(text.slice(end, next))?.[0] ?? ''
    const kept = preceding.slice(0, preceding.length - before.length)
    if (kept.length > 0) {
      parts.push(renderTextRun(kept, `${key}:t${index}`, ctx, outer))
    }
    parts.push(ctx.renderClaim(marker, `${key}:c${index}`, { before, after }))
    cursor = end + after.length
  }
  if (cursor < text.length) {
    parts.push(renderTextRun(text.slice(cursor), `${key}:t${markers.length}`, ctx, outer))
  }
  return parts.map((part, index) => <Fragment key={`${key}:p${index}`}>{part}</Fragment>)
}

function renderLink(
  key: string,
  label: string,
  url: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  return (
    <MarkdownText
      key={key}
      style={[outer, styles.link, ctx.tone.link]}
      onPress={() => openMarkdownHref(url, ctx.onOpenFile)}
    >
      {label}
    </MarkdownText>
  )
}

function renderPhrasing(
  node: PhrasingContent,
  key: string,
  ctx: MarkdownInlineContext,
  outer: SpanStyle
): ReactNode {
  switch (node.type) {
    case 'text':
      return <Fragment key={key}>{renderClaimedTextRun(node.value, key, ctx, outer)}</Fragment>
    case 'break':
      return <Fragment key={key}>{'\n'}</Fragment>
    case 'inlineMath':
      return <MobileMarkdownMath key={key} source={node.value} />
    case 'inlineTag': {
      const tagStyle =
        node.tag === 'kbd'
          ? styles.inlineCode
          : node.tag === 'mark'
            ? { backgroundColor: colors.bgRaised }
            : {
                position: 'relative' as const,
                top: node.tag === 'sup' ? -4 : 3,
                fontSize: 10 * ctx.textScale
              }
      const style = [outer, tagStyle]
      return (
        <MarkdownText key={key} style={style}>
          {renderInline(node.children, ctx, style, `${key}.`)}
        </MarkdownText>
      )
    }
    case 'emphasis':
    case 'strong':
    case 'delete': {
      const emphasis =
        node.type === 'strong'
          ? [styles.bold, ctx.tone.text]
          : node.type === 'emphasis'
            ? styles.italic
            : styles.strike
      const spanStyle = [outer, emphasis]
      return (
        <MarkdownText key={key} style={spanStyle}>
          {renderInline(node.children, ctx, spanStyle, `${key}.`)}
        </MarkdownText>
      )
    }
    case 'inlineCode': {
      // A span keeps its line's leading; only its own smaller size scales.
      const size =
        ctx.textScale !== 1 ? { fontSize: styles.inlineCode.fontSize * ctx.textScale } : null
      return ctx.onOpenFile && isFilePathCodeSpan(node.value) ? (
        <MarkdownText
          key={key}
          style={[
            outer,
            styles.inlineCode,
            size,
            ctx.tone.inlineCode,
            styles.inlineCodeLink,
            ctx.tone.link
          ]}
          onPress={() => ctx.onOpenFile?.(normalizeFilePath(node.value.trim()))}
        >
          {node.value}
        </MarkdownText>
      ) : (
        <MarkdownText key={key} style={[outer, styles.inlineCode, size, ctx.tone.inlineCode]}>
          {node.value}
        </MarkdownText>
      )
    }
    case 'link':
      return renderLink(key, plainText(node), node.url, ctx, outer)
    case 'image':
      return renderLink(key, node.alt || 'image', node.url, ctx, outer)
    case 'footnoteReference':
      return (
        <MarkdownText key={key} style={[outer, styles.footnoteReference, ctx.tone.secondary]}>
          {`[${node.label ?? node.identifier}]`}
        </MarkdownText>
      )
    case 'html':
      return <Fragment key={key}>{node.value}</Fragment>
    // markdown-it resolves references itself, so these only carry their text.
    case 'linkReference':
    case 'imageReference':
      return <Fragment key={key}>{plainText(node)}</Fragment>
  }
}

/** Inline content as spans. iOS range-selectable spans are styled from the root alone, so `outer`
 *  restates the enclosing emphasis on every span inside it. */
export function renderInline(
  nodes: readonly PhrasingContent[],
  ctx: MarkdownInlineContext,
  outer?: SpanStyle,
  keyPrefix = ''
): ReactNode[] {
  return nodes.map((node, index) => renderPhrasing(node, `${keyPrefix}${index}`, ctx, outer))
}
