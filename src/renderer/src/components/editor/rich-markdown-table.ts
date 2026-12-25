import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/core'
import { renderTableToMarkdown, Table } from '@tiptap/extension-table'

const tokenizer = Table.config.markdownTokenizer

// Unicode noncharacter, so it cannot collide with authored text.
const VERBATIM_PIPE = '\uFDD0'

// Parsed before the table splits into cells, so escaping their pipes would change their source.
const VERBATIM_NODE_TYPES = new Set([
  'markdownDocLink',
  'rawMarkdownHtmlBlock',
  'rawMarkdownHtmlInline',
  'richMarkdownHtmlSuperscriptLink',
  'richMarkdownLiteral'
])

function maskVerbatimPipes(node: JSONContent, helpers: MarkdownRendererHelpers): JSONContent {
  if (node.type && VERBATIM_NODE_TYPES.has(node.type)) {
    const value = helpers.renderChildren(node).replaceAll('|', VERBATIM_PIPE)
    return { ...node, type: 'richMarkdownLiteral', attrs: { value } }
  }
  return node.content
    ? { ...node, content: node.content.map((child) => maskVerbatimPipes(child, helpers)) }
    : node
}

function escapeCellPipes(markdown: string): string {
  // A pipe after an odd backslash run is already escaped; another backslash would split the cell.
  return markdown.replace(/(?<!\\)((?:\\\\)*)\|/g, '$1\\|')
}

export const RichMarkdownTable = Table.extend({
  renderMarkdown: (node, helpers) =>
    renderTableToMarkdown(maskVerbatimPipes(node, helpers), {
      ...helpers,
      renderChildren: (nodes, separator) =>
        escapeCellPipes(helpers.renderChildren(nodes, separator))
    }).replaceAll(VERBATIM_PIPE, '|'),
  markdownTokenizer:
    tokenizer && typeof tokenizer !== 'function'
      ? {
          ...tokenizer,
          start(source) {
            const firstEnd = source.indexOf('\n')
            if (firstEnd === -1) {
              return -1
            }
            const secondEnd = source.indexOf('\n', firstEnd + 1)
            // Upstream tests only two lines, but splits the entire remaining document.
            const prefix = secondEnd === -1 ? source : source.slice(0, secondEnd)
            return typeof tokenizer.start === 'function' ? tokenizer.start(prefix) : -1
          }
        }
      : tokenizer
})
