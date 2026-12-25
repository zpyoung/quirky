import type { MarkdownLexerConfiguration, MarkdownToken, MarkdownTokenizer } from '@tiptap/core'
import { OrderedList, ORDERED_LIST_MARKER_PATTERN } from '@tiptap/extension-list'
import { createMarkdownFenceTracker } from './markdown-fence-scanner'
import type { RichMarkdownSourceTransport } from './rich-markdown-source-transport'
import { expandColumns } from './tiptap-marked-facade'

const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)
const orderedItemText = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s+\\S`)
// The lines where the base tokenizer ends an item's paragraph.
const itemParagraphEnd =
  /^\s*(?:$|>|```|~~~|\$\$|[-+*]\s|\d+[.)]\s|#{1,6}(?:\s|$)|(?:_[ \t]*){3,}$|(?:\*[ \t]*){3,}$)/

const baseTokenizer = OrderedList.config.markdownTokenizer as MarkdownTokenizer

// An unindented toggle ends the list; the base tokenizer would take it as item text.
function sliceBeforeUnindentedDetails(source: string): string {
  if (!/\n<details\b/i.test(source)) {
    return source
  }
  const fences = createMarkdownFenceTracker()
  const lines = source.split('\n')
  const end = lines.findIndex((line, index) => {
    if (index > 0 && !fences.insideFence && /^<details\b/i.test(line)) {
      return true
    }
    fences.consume(line.trimStart())
    return false
  })
  return end === -1 ? source : lines.slice(0, end).join('\n')
}

// Why: a placeholder hides its HTML's indent, so parent lists would dedent only the text around it.
function exposeHtmlContinuationIndent(
  source: string,
  transport: RichMarkdownSourceTransport
): string {
  const placeholder = transport.startFor('block-html')
  if (!source.includes(placeholder)) {
    return source
  }
  let inItemParagraph = false
  return source
    .split('\n')
    .map((line) => {
      if (itemParagraphEnd.test(line)) {
        inItemParagraph = orderedItemText.test(line)
        return line
      }
      const html = inItemParagraph ? transport.match(line, 'block-html') : null
      if (!html) {
        return line
      }
      const value = html.value.trimStart()
      const indent = html.value.slice(0, html.value.length - value.length)
      return indent + transport.create('block-html', value) + line.slice(html.raw.length)
    })
    .join('\n')
}

// Why: the base tokenizer drops part of the indent that keeps continuation HTML inside its item.
function restoreHtmlContinuationIndent(
  list: MarkdownToken,
  lexer: MarkdownLexerConfiguration
): void {
  for (const item of list.items ?? []) {
    const paragraph = item.tokens?.[0]
    const marker = item.raw?.match(/^\s*(\S+[ \t])[ \t]*\S/)?.[1]
    if (
      marker &&
      paragraph?.type === 'paragraph' &&
      paragraph.raw?.includes('\n') &&
      paragraph.tokens?.some((token) => token.type === 'rawMarkdownHtmlInline')
    ) {
      const sourceLines = item.raw?.split('\n') ?? []
      paragraph.raw = paragraph.raw
        .split('\n')
        .map((line, index) => {
          if (index === 0) {
            return line
          }
          // Ancestor lists add their own indent on save, so keep no more than this item's.
          const sourceIndent = expandColumns(sourceLines[index]?.match(/^[ \t]*/)?.[0] ?? '')
          return ' '.repeat(Math.min(sourceIndent, marker.length)) + line.trimStart()
        })
        .join('\n')
      paragraph.tokens = lexer.inlineTokens(paragraph.raw)
    }
  }
}

export function createRichMarkdownOrderedList(transport: RichMarkdownSourceTransport) {
  return OrderedList.extend({
    addAttributes() {
      // Why: Markdown reads only numeric markers, so a lettered HTML paste shows and saves as "1."
      const { type: _letteredType, ...attributes } = this.parent?.() ?? {}
      return attributes
    },
    markdownTokenizer: {
      ...baseTokenizer,
      tokenize(src, tokens, lexer) {
        // Why: the base tokenizer scans the full remaining source before rejecting a non-list.
        if (!orderedListStart.test(src)) {
          return undefined
        }
        const source = exposeHtmlContinuationIndent(sliceBeforeUnindentedDetails(src), transport)
        const token = baseTokenizer.tokenize(source, tokens, lexer)
        if (!token) {
          return undefined
        }
        restoreHtmlContinuationIndent(token, lexer)
        // Marked advances by raw, so it has to be the source text it was given.
        const lineCount = token.raw?.split('\n').length
        return { ...token, raw: src.split('\n', lineCount).join('\n') }
      }
    }
  })
}
