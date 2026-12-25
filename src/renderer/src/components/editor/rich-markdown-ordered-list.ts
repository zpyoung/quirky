import type { MarkdownLexerConfiguration, MarkdownToken, MarkdownTokenizer } from '@tiptap/core'
import { OrderedList, ORDERED_LIST_MARKER_PATTERN } from '@tiptap/extension-list'

const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)

const baseTokenizer = OrderedList.config.markdownTokenizer as MarkdownTokenizer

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
      // Ancestor lists add their own indent on save, so keep no more than this item's.
      const itemIndent = (line = ''): string =>
        (line.match(/^[ \t]*/)?.[0] ?? '').slice(0, marker.length)
      const sourceLines = item.raw?.split('\n') ?? []
      paragraph.raw = paragraph.raw
        .split('\n')
        .map((line, index) =>
          index === 0 ? line : itemIndent(sourceLines[index]) + line.trimStart()
        )
        .join('\n')
      paragraph.tokens = lexer.inlineTokens(paragraph.raw)
      for (const token of paragraph.tokens) {
        if (token.type === 'rawMarkdownHtmlInline' && token.text) {
          token.text = itemIndent(token.text) + token.text.trimStart()
        }
      }
    }
    for (const nested of item.tokens ?? []) {
      if (nested.ordered) {
        restoreHtmlContinuationIndent(nested, lexer)
      }
    }
  }
}

export const RichMarkdownOrderedList = OrderedList.extend({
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
      // An unindented toggle ends the list; the base tokenizer would take it as item text.
      const detailsStart = src.search(/\n<details\b/i)
      const token = baseTokenizer.tokenize(
        detailsStart === -1 ? src : src.slice(0, detailsStart),
        tokens,
        lexer
      )
      if (token) {
        restoreHtmlContinuationIndent(token, lexer)
      }
      return token
    }
  }
})
