import { escapeAttr, escapeLiteralHtml } from './markdown-escaping'
import { ITEM_PARAGRAPH_ATTRIBUTE, renderInline, SOFT_BREAK } from './markdown-inline-render'
import { renderListItems } from './markdown-list-render'
import {
  indentationWidth,
  isThematicBreak,
  parseListTree,
  removeIndentation
} from './markdown-list-parse'
import { closesFence, openingFence } from './markdown-code-fence'
import { isTableSeparator, splitTableRow } from './markdown-table-rows'
import { blockMarkdown } from './html-block-markdown'
import type { RichMarkdownEditorScope } from './document-scope'

/** Whether a line opens a block of its own, which is what ends the paragraph being gathered. */
export function isBlockStart(line: string): boolean {
  return (
    /^( {0,3}(?:```|~~~)| {0,3}#{1,6}\s+| {0,3}>|\s*(?:[-*+]|\d+[.)])\s+)/.test(line) ||
    isThematicBreak(line)
  )
}

// Trailing spaces are ignored: notes saved before wrote a quote's blank line as `> ` rather than `>`.
const withoutTrailingSpaces = (markdown: string) =>
  markdown
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
const unquote = (markdown: string) => withoutTrailingSpaces(markdown.replace(/^> ?/gm, ''))
const unindented = (markdown: string) => markdown.replace(/^[> ]+/gm, '')

// Use quote blocks only when they save the source (or older builds' list indent) or what the literal paragraph saves; the list reader drops lazy lines.
// A code block always keeps the quote blocks: the literal paragraph reads its fences as inline code and joins the code onto one line.
function quoteMarkup(probe: () => Element, quote: string[], structured: string): string {
  const literal = `<p>${renderInline(quote.join('\n').trim()).replace(/\n/g, '<br />')}</p>`
  if (structured === literal || structured.includes('<pre')) {
    return structured
  }
  const element = probe()
  element.innerHTML = structured
  const structuredMarkdown = blockMarkdown(element)
  const saved = unquote(structuredMarkdown)
  const source = withoutTrailingSpaces(quote.join('\n'))
  if (
    saved === source ||
    // Only an indent-only difference can be older builds' list indent, so skip that serialization otherwise.
    (unindented(saved) === unindented(source) && unquote(blockMarkdown(element, true)) === source)
  ) {
    return structured
  }
  element.innerHTML = literal
  return blockMarkdown(element) === structuredMarkdown ? structured : literal
}

const isIndentedCode = (line: string) => indentationWidth(line.match(/^[ \t]*/)?.[0] ?? '') >= 4

const codeBlockHtml = (code: string[], language = '') =>
  `<pre data-language="${escapeAttr(language)}"><code>${escapeLiteralHtml(code.join('\n'))}</code></pre>`

/** The source lines one top-level block was read from, as a half-open range. */
export type MarkdownLineSpan = { start: number; end: number }

// Read fenced/table/list blocks by their own consumed line runs, not flat replacements; empty source still needs paragraph for placeholder.
// Inside a list item paragraphs read `<br>` tokens, the item writer's spelling of a break that is not a wrapped line.
export function markdownToHtml(
  scope: RichMarkdownEditorScope,
  markdown: string,
  insideListItem = false,
  spans: MarkdownLineSpan[] = []
): string {
  let lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let html: string[] = []
  let index = 0
  let listOpen = false
  let blockStart = 0
  const parents: { lines: string[]; html: string[]; index: number; listOpen: boolean }[] = []
  let quoteProbe: Element | null = null
  // Inert document so probed images and links never load.
  const probe = () =>
    (quoteProbe ??= scope
      .getDocument()
      .implementation.createHTMLDocument('')
      .createElement('blockquote'))
  const recordSpan = () => {
    if (parents.length === 0 && html.length > spans.length) {
      let end = index
      while (end > blockStart && !lines[end - 1]?.trim()) {
        end -= 1
      }
      spans.push({ start: blockStart, end })
    }
  }
  while (index < lines.length || parents.length > 0) {
    recordSpan()
    if (index >= lines.length) {
      const parent = parents.pop()
      if (!parent) {
        break
      }
      const markup = quoteMarkup(probe, lines, html.join('\n') || '<p><br /></p>')
      lines = parent.lines
      html = parent.html
      index = parent.index
      listOpen = parent.listOpen
      html.push(`<blockquote>${markup}</blockquote>`)
      continue
    }
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }
    if (parents.length === 0) {
      blockStart = index
    }
    const afterBlank = !lines[index - 1]?.trim()
    if (afterBlank && /^\S/.test(line)) {
      listOpen = false
    }
    // Under a list the same indentation can be the text of an item, which must not turn into code.
    if (afterBlank && !listOpen && isIndentedCode(line)) {
      const code: string[] = []
      while (
        index < lines.length &&
        (!lines[index]?.trim() || isIndentedCode(lines[index] ?? ''))
      ) {
        code.push(removeIndentation(lines[index] ?? '', 4))
        index += 1
      }
      while (!code.at(-1)?.trim()) {
        code.pop()
      }
      html.push(codeBlockHtml(code))
      continue
    }
    const fence = openingFence(line)
    if (fence) {
      index += 1
      const code: string[] = []
      const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
      while (index < lines.length && !closesFence(lines[index] ?? '', fence.fence)) {
        code.push((lines[index] ?? '').replace(fenceIndent, ''))
        index += 1
      }
      if (index < lines.length) {
        index += 1
      }
      html.push(codeBlockHtml(code, fence.language))
      continue
    }
    if (isThematicBreak(line)) {
      html.push('<hr />')
      index += 1
      continue
    }
    if (
      line.includes('|') &&
      index + 1 < lines.length &&
      isTableSeparator(lines[index + 1] ?? '')
    ) {
      const headers = splitTableRow(line, true)
      index += 2
      const rows: string[][] = []
      while (
        index < lines.length &&
        (lines[index] ?? '').includes('|') &&
        (lines[index] ?? '').trim()
      ) {
        rows.push(splitTableRow(lines[index] ?? '', true))
        index += 1
      }
      const head = headers.map((cell) => `<th>${renderInline(cell, true)}</th>`).join('')
      // Short rows pad to the header width; wider rows keep every cell so none of their text drops on save.
      const body = rows
        .map((row) => {
          const cells =
            row.length < headers.length ? headers.map((_, cellIndex) => row[cellIndex] ?? '') : row
          return `<tr>${cells.map((cell) => `<td>${renderInline(cell, true)}</td>`).join('')}</tr>`
        })
        .join('')
      html.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`)
      continue
    }
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+)$/)
    if (heading) {
      const level = heading[1]!.length
      html.push(`<h${level}>${renderInline(heading[2]!.trim())}</h${level}>`)
      index += 1
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^ {0,3}>/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^ {0,3}>\s?/, ''))
        index += 1
      }
      parents.push({ lines, html, index, listOpen })
      lines = quote
      html = []
      index = 0
      listOpen = false
      continue
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const list = parseListTree(lines, index)
      // Empty marker produces no list item and no index progress; fall through as text instead of continuing forever.
      if (list.nextIndex > index) {
        html.push(
          renderListItems(scope, list.items, (content) => markdownToHtml(scope, content, true))
        )
        index = list.nextIndex
        listOpen = true
        continue
      }
    }
    const paragraph: string[] = []
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() &&
      !isBlockStart(lines[index] ?? '') &&
      !(
        index + 1 < lines.length &&
        (lines[index] ?? '').includes('|') &&
        isTableSeparator(lines[index + 1] ?? '')
      )
    ) {
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    if (paragraph.length === 0) {
      // Consume text when isBlockStart admits line no reader accepts (# /- /invalid fence language); otherwise loop never advances.
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    const text = renderInline(paragraph.join('\n'), insideListItem)
    html.push(
      insideListItem
        ? `<p ${ITEM_PARAGRAPH_ATTRIBUTE}="">${text.replace(/\n/g, SOFT_BREAK)}</p>`
        : `<p>${text.replace(/\n/g, '<br />')}</p>`
    )
  }
  recordSpan()
  return html.join('\n') || '<p class="is-empty"><br /></p>'
}
