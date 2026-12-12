import type { Code, List, RootContent, Table } from 'mdast'
import { Fragment, createElement, useState, type ReactNode } from 'react'
import { colors, spacing } from '../theme/mobile-theme'
import { MobileMarkdownMath } from './MobileMarkdownMath'
import {
  Pressable,
  ScrollView,
  Text as NativeText,
  View,
  type StyleProp,
  type TextStyle
} from 'react-native'
import type { NativeChatVisualDirective } from '../../../src/shared/native-chat-visual-directive'
import { isMobileMermaidLanguage } from './mobile-mermaid-language'
import { mobileMarkdownTableColumnWidths } from './mobile-markdown-table-columns'
import { mobileMarkdownVisualPlaceholderIndex } from './mobile-markdown-visual-lines'
import {
  openMarkdownHref,
  renderInline,
  type MarkdownInlineContext
} from './mobile-markdown-inline'
import { MARKDOWN_TONES, scaledMarkdownText, styles } from './mobile-markdown-styles'
import { MarkdownText } from './mobile-markdown-text'
import { codeFenceClosed, plainText } from './mobile-markdown-tree'
import { MermaidDiagram } from './pr-sidebar/MermaidDiagram'
import { GitHubAttachmentImage } from './GitHubAttachmentImage'
import {
  resolveGitHubAttachmentImageSource,
  type GitHubAttachmentImageUrls
} from '../../../src/shared/github/attachment-images'

/** Prose base size — passed to MermaidDiagram fallback mono text. */
const MERMAID_BASE = 13
/** Containers nested deeper than this draw as plain text, so a pathological nesting cannot
 *  exhaust native layout. */
const MAX_NESTING = 8

export type MarkdownBlockContext = MarkdownInlineContext & {
  /** The text is still arriving: a diagram stays code until it stops. */
  growing: boolean
  listText: StyleProp<TextStyle>
  /** Interactive children own their touches and must forward the row action. */
  rowLongPress?: () => void
  directives: readonly NativeChatVisualDirective[]
  renderImage?: (href: string, alt: string) => ReactNode
  attachmentImageUrls?: GitHubAttachmentImageUrls
  renderVisual?: (directive: NativeChatVisualDirective, index: number) => ReactNode
  mermaidOccurrences: Map<string, number>
  /** Full-size presentation for a code block, diagram or table, injected by the owning
   *  route (chat prose). Absent elsewhere, so shared Markdown carries no copy/clipboard
   *  surface into routes that never expand. */
  renderExpandable?: MarkdownExpandableRender
}

/** Presentation of one expandable block; the injector owns the full-size component. */
export type MarkdownExpandableRender = (args: {
  title: string
  copyText?: string
  expandLabel?: string
  keepMounted?: boolean
  renderFull: () => ReactNode
  children: ReactNode
}) => ReactNode

/** How a paragraph draws in the container holding it. */
export type ParagraphText = { style: StyleProp<TextStyle>; selectable: boolean }

function renderCode(node: Code, key: number, ctx: MarkdownBlockContext): ReactNode {
  // Mermaid fences render as diagrams (WebView), not as raw code — same as PR sidebar.
  // Growing or unclosed fences are still streaming: mounting the WebView per tick would
  // reload its document up to 20x/sec, so they stay raw code until done.
  let diagram: ReactNode = null
  if (isMobileMermaidLanguage(node.lang ?? undefined) && !ctx.growing && codeFenceClosed(node)) {
    const occurrence = ctx.mermaidOccurrences.get(node.value) ?? 0
    ctx.mermaidOccurrences.set(node.value, occurrence + 1)
    diagram = (
      // In chat the wrapper below owns the one expand action; the diagram's own viewer
      // would be a second expand API over the same diagram.
      <MermaidDiagram
        key={`${node.value}:${occurrence}`}
        source={node.value}
        base={MERMAID_BASE}
        expandable={!ctx.renderExpandable}
      />
    )
    if (!ctx.renderExpandable) {
      return diagram
    }
  }
  const codeText = [styles.codeText, scaledMarkdownText(styles.codeText, ctx.textScale)]
  const block = diagram ?? (
    <View key={key} style={styles.codeBlock}>
      {node.lang ? <NativeText style={styles.codeLanguage}>{node.lang}</NativeText> : null}
      <MarkdownText selectable style={codeText}>
        {node.value}
      </MarkdownText>
    </View>
  )
  if (!ctx.renderExpandable || ctx.growing || !codeFenceClosed(node)) {
    return block
  }
  return createElement(
    Fragment,
    { key },
    ctx.renderExpandable({
      title: diagram ? 'Mermaid diagram' : node.lang || 'Code',
      copyText: node.value,
      expandLabel: diagram ? 'Open mermaid diagram full size' : undefined,
      keepMounted: diagram !== null,
      renderFull: () =>
        createElement(MarkdownText, { selectable: true, style: codeText }, node.value),
      children: block
    })
  )
}

function renderList(node: List, key: number, ctx: MarkdownBlockContext, depth: number): ReactNode {
  const itemText: ParagraphText = { style: ctx.listText, selectable: true }
  return (
    <View key={key} style={styles.list}>
      {node.children.map((item, itemIndex) => (
        <View key={itemIndex} style={styles.listItem}>
          {item.checked == null ? (
            <NativeText style={[styles.listMarker, ctx.tone.secondary]}>
              {node.ordered ? `${(node.start ?? 1) + itemIndex}.` : '-'}
            </NativeText>
          ) : (
            <View
              style={[styles.taskMarker, { height: styles.listText.lineHeight * ctx.textScale }]}
              accessible
              accessibilityRole="checkbox"
              focusable={false}
              role="checkbox"
              aria-checked={item.checked}
              aria-disabled
              accessibilityState={{ checked: item.checked, disabled: true }}
              accessibilityLabel={item.checked ? 'Completed task' : 'Incomplete task'}
            >
              <NativeText
                aria-hidden
                style={{ color: item.checked ? colors.accent : colors.textMuted }}
              >
                {item.checked ? '☑' : '☐'}
              </NativeText>
            </View>
          )}
          <View style={styles.listItemBody}>
            {renderBlocks(item.children, ctx, itemText, depth + 1)}
          </View>
        </View>
      ))}
    </View>
  )
}

function renderTable(node: Table, key: number, ctx: MarkdownBlockContext): ReactNode {
  const rows = node.children.map((row) => row.children)
  // Rows lay out independently, so a shared width per column is what lines them up.
  const columnWidths = mobileMarkdownTableColumnWidths(
    rows.map((cells) => cells.map((cell) => plainText(cell)))
  )
  // A table keeps its own dark surface, so its spans keep the default palette.
  const cellCtx = { ...ctx, tone: MARKDOWN_TONES.default }
  const table = (
    <View style={styles.table}>
      {rows.map((cells, rowIndex) => (
        <View key={rowIndex} style={styles.tableRow}>
          {columnWidths.map((width, cellIndex) => (
            <MarkdownText
              key={cellIndex}
              selectable
              style={[
                styles.tableCell,
                rowIndex === 0 ? styles.tableHeader : null,
                scaledMarkdownText(styles.tableCell, ctx.textScale),
                { width: width * ctx.textScale, textAlign: node.align?.[cellIndex] ?? 'left' }
              ]}
            >
              {renderInline(cells[cellIndex]?.children ?? [], cellCtx)}
            </MarkdownText>
          ))}
        </View>
      ))}
    </View>
  )
  const scroller = (
    <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false}>
      {table}
    </ScrollView>
  )
  if (!ctx.renderExpandable || ctx.growing) {
    return scroller
  }
  return createElement(
    Fragment,
    { key },
    ctx.renderExpandable({ title: 'Table', renderFull: () => table, children: scroller })
  )
}

function renderBlock(
  node: RootContent,
  key: number,
  ctx: MarkdownBlockContext,
  text: ParagraphText,
  depth: number
): ReactNode {
  if (depth > MAX_NESTING && 'children' in node) {
    return (
      <MarkdownText key={key} selectable={text.selectable} style={text.style}>
        {plainText(node)}
      </MarkdownText>
    )
  }
  switch (node.type) {
    case 'paragraph': {
      const [only] = node.children
      const visual =
        node.children.length === 1 && only?.type === 'text'
          ? mobileMarkdownVisualPlaceholderIndex(only.value, ctx.directives.length)
          : null
      if (visual !== null) {
        const directive = ctx.directives[visual]
        return directive && ctx.renderVisual ? (
          <Fragment key={`visual:${visual}:${directive.file}`}>
            {ctx.renderVisual(directive, visual)}
          </Fragment>
        ) : null
      }
      if (ctx.attachmentImageUrls) {
        let chunks: ReactNode[] | undefined
        let start = 0
        const flushText = (end: number): void => {
          if (end > start) {
            chunks?.push(
              <MarkdownText key={start} selectable={text.selectable} style={text.style}>
                {renderInline(node.children.slice(start, end), ctx)}
              </MarkdownText>
            )
          }
        }
        for (const [index, child] of node.children.entries()) {
          if (child.type !== 'image') {
            continue
          }
          const uri = resolveGitHubAttachmentImageSource(child.url, ctx.attachmentImageUrls)
          if (uri !== child.url) {
            chunks ??= []
            flushText(index)
            chunks.push(
              <GitHubAttachmentImage key={index} href={child.url} uri={uri} alt={child.alt ?? ''} />
            )
            start = index + 1
          }
        }
        if (chunks) {
          flushText(node.children.length)
          return <View key={key}>{chunks}</View>
        }
      }
      if (node.children.length === 1 && only?.type === 'image' && ctx.renderImage) {
        return <Fragment key={key}>{ctx.renderImage(only.url, only.alt ?? '')}</Fragment>
      }
      if (node.children.length === 1 && only?.type === 'image' && /^https?:\/\//i.test(only.url)) {
        return (
          <Pressable
            key={key}
            style={styles.imageFrame}
            onPress={() => openMarkdownHref(only.url, ctx.onOpenFile)}
            onLongPress={ctx.rowLongPress}
          >
            <NativeText style={styles.link}>{only.alt || 'Open image'}</NativeText>
            <NativeText style={styles.imageCaption} numberOfLines={1}>
              {only.url}
            </NativeText>
          </Pressable>
        )
      }
      return (
        <MarkdownText key={key} selectable={text.selectable} style={text.style}>
          {renderInline(node.children, ctx)}
        </MarkdownText>
      )
    }
    case 'heading': {
      const headingSize =
        node.depth === 1
          ? styles.headingTitle
          : node.depth === 2
            ? styles.headingLarge
            : styles.heading
      return (
        <MarkdownText
          key={key}
          selectable
          style={[
            styles.heading,
            headingSize,
            scaledMarkdownText(headingSize, ctx.textScale),
            ctx.tone.text
          ]}
        >
          {renderInline(node.children, ctx)}
        </MarkdownText>
      )
    }
    case 'blockquote': {
      const first = node.children[0]
      const leading = first?.type === 'paragraph' ? first.children[0] : null
      const match =
        leading?.type === 'text'
          ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\n|$)/i.exec(leading.value)
          : null
      const kind = match?.[1]?.toLowerCase()
      const tint =
        kind === 'warning'
          ? colors.statusAmber
          : kind === 'caution'
            ? colors.statusRed
            : colors.accent
      let children = node.children
      if (match && leading?.type === 'text' && first?.type === 'paragraph') {
        const rest = leading.value.slice(match[0].length)
        const prose = rest
          ? [{ ...leading, value: rest }, ...first.children.slice(1)]
          : first.children.slice(1)
        children = prose.length
          ? [{ ...first, children: prose }, ...children.slice(1)]
          : children.slice(1)
      }
      return (
        <View key={key} style={[styles.quote, kind ? { borderLeftColor: tint } : null]}>
          {kind ? (
            <MarkdownText style={[styles.bold, { color: tint, marginBottom: spacing.xs }]}>
              {kind.charAt(0).toUpperCase() + kind.slice(1)}
            </MarkdownText>
          ) : null}
          {renderBlocks(
            children,
            ctx,
            {
              style: [
                styles.quoteText,
                scaledMarkdownText(styles.quoteText, ctx.textScale),
                ctx.tone.secondary
              ],
              selectable: true
            },
            depth + 1
          )}
        </View>
      )
    }
    case 'math':
      return <MobileMarkdownMath key={key} source={node.value} display />
    case 'details':
      return (
        <MarkdownDisclosure
          key={key}
          open={node.open}
          label={node.summary.length ? renderInline(node.summary, ctx) : 'Details'}
        >
          {renderBlocks(node.children, ctx, text, depth + 1)}
        </MarkdownDisclosure>
      )
    case 'code':
      return renderCode(node, key, ctx)
    case 'list':
      return renderList(node, key, ctx, depth)
    case 'table':
      return renderTable(node, key, ctx)
    case 'thematicBreak':
      return <View key={key} style={styles.rule} />
    case 'footnoteDefinition':
      return (
        <View key={key} style={styles.listItem}>
          <NativeText style={[styles.listMarker, ctx.tone.secondary]}>
            {`[${node.label ?? node.identifier}]`}
          </NativeText>
          <View style={styles.listItemBody}>
            {renderBlocks(node.children, ctx, { style: ctx.listText, selectable: true }, depth + 1)}
          </View>
        </View>
      )
    case 'html':
      return (
        <MarkdownText key={key} selectable={text.selectable} style={text.style}>
          {node.value}
        </MarkdownText>
      )
    // Inline content never sits at block level in a parsed tree; drawn as text if it does.
    case 'break':
    case 'delete':
    case 'emphasis':
    case 'footnoteReference':
    case 'image':
    case 'imageReference':
    case 'inlineCode':
    case 'inlineMath':
    case 'inlineTag':
    case 'link':
    case 'linkReference':
    case 'strong':
    case 'text':
      return (
        <MarkdownText key={key} selectable={text.selectable} style={text.style}>
          {renderInline([node], ctx)}
        </MarkdownText>
      )
    case 'definition':
    case 'listItem':
    case 'tableCell':
    case 'tableRow':
    case 'yaml':
      return null
  }
}

function MarkdownDisclosure({
  open,
  label,
  children
}: {
  open: boolean
  label: ReactNode
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState(open)
  return (
    <View style={styles.quote}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
      >
        <MarkdownText style={styles.bold}>
          {expanded ? '▾ ' : '▸ '}
          {label}
        </MarkdownText>
      </Pressable>
      {expanded ? children : null}
    </View>
  )
}

/** Block content as views; `text` is how paragraphs draw in the container holding them. */
export function renderBlocks(
  nodes: readonly RootContent[],
  ctx: MarkdownBlockContext,
  text: ParagraphText,
  depth = 0
): ReactNode[] {
  return nodes.map((node, index) => renderBlock(node, index, ctx, text, depth))
}
