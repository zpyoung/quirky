import { codeFenceFor } from './markdown-code-fence'
import { BARE_URL_LINK_ATTRIBUTE, SOFT_BREAK_ATTRIBUTE } from './markdown-inline-render'

function renderedText(node: Node): string {
  if (node.nodeType === Node.COMMENT_NODE) {
    return ''
  }
  if (node instanceof Element) {
    if (node.tagName.toLowerCase() === 'br') {
      return '\n'
    }
    return Array.from(node.childNodes).map(renderedText).join('')
  }
  return node.textContent ?? ''
}

// A code span cannot hold a line break (readers turn it into a space), and a raw newline would end a table row or heading.
function inlineCodeText(node: Node): string {
  return textContent(node).replace(/\n/g, ' ')
}

/** A node's text with line breaks kept and browser-created non-breaking spaces turned back into spaces. */
export function textContent(node: Node): string {
  return renderedText(node).replace(/ /g, ' ')
}

function codeMarkdown(code: string): string {
  if (!code) {
    return ''
  }
  const delimiter = codeFenceFor(code, 1)
  const padding =
    code.startsWith('`') ||
    code.endsWith('`') ||
    (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code))
      ? ' '
      : ''
  return `${delimiter}${padding}${code}${padding}${delimiter}`
}

// A list item keeps newlines as wrapped lines, so none may come from an attribute.
function attributeText(node: Element, name: string): string {
  return (node.getAttribute(name) ?? '').replace(/\r\n?|\n/g, ' ')
}

function titleMarkdown(node: Element): string {
  const title = node.getAttribute('title')
  return title === null || /[")\r\n\\]/.test(title) ? '' : ` "${title}"`
}

function isInlineCode(node: Node): boolean {
  return (
    node instanceof Element &&
    node.tagName.toLowerCase() === 'code' &&
    node.parentElement !== null &&
    node.parentElement.tagName.toLowerCase() !== 'pre'
  )
}

/**
 * How breaks inside the serialized run are spelled: `newline` for multi-line blocks, `cell` for table
 * cells and `item` for list items, whose only newlines are the wrapped lines they were read with. Items
 * also turn sibling P/DIV blocks (native Enter) into breaks.
 */
export type InlineLineBreaks = 'newline' | 'cell' | 'item'

export const LINE_BREAK_TAG = '<br />'

// A soft break stays the newline it was read from; cells have no such spelling.
function lineBreakMarkdown(node: Element, breaks: InlineLineBreaks): string {
  return breaks === 'newline' || (breaks === 'item' && node.hasAttribute(SOFT_BREAK_ATTRIBUTE))
    ? '\n'
    : LINE_BREAK_TAG
}

// Cells and items reopen `<br>` tokens as breaks, so escape only that opener in typed text; raw newlines render as spaces.
function singleLineText(text: string): string {
  return text.replace(/\r\n?|\n/g, ' ').replace(/<(?=[bB][rR][ \t]*\/?>)/g, '&lt;')
}

/** Where the trailing run of `<br />` tags (spaces between them included) starts, and its length. */
export function trailingLineBreaks(markdown: string): { start: number; count: number } {
  let start = markdown.length
  let count = 0
  for (;;) {
    let end = start
    while (end > 0 && /\s/.test(markdown[end - 1] ?? '')) {
      end -= 1
    }
    if (!markdown.endsWith(LINE_BREAK_TAG, end)) {
      return { start, count }
    }
    start = end - LINE_BREAK_TAG.length
    count += 1
  }
}

function markMarkdown(delimiter: string, inner: string, breaks: InlineLineBreaks): string {
  if (breaks === 'newline') {
    const body = inner.trim()
    if (!body) {
      return inner
    }
    const start = inner.length - inner.trimStart().length
    return `${inner.slice(0, start)}${delimiter}${body}${delimiter}${inner.slice(start + body.length)}`
  }
  // Edge breaks go outside the delimiters: CommonMark readers leave `**a<br />**` unclosed.
  let start = 0
  while (inner[start] === '\n' || inner.startsWith(LINE_BREAK_TAG, start)) {
    start += inner[start] === '\n' ? 1 : LINE_BREAK_TAG.length
  }
  let end = inner.length
  while (end > start && (inner[end - 1] === '\n' || inner.endsWith(LINE_BREAK_TAG, end))) {
    end -= inner[end - 1] === '\n' ? 1 : LINE_BREAK_TAG.length
  }
  const body = inner.slice(start, end)
  return body ? `${inner.slice(0, start)}${delimiter}${body}${delimiter}${inner.slice(end)}` : inner
}

function isCollapsibleText(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE && /^[ \t\r\n]*$/.test(node.textContent ?? '')
}

// The last node that draws something, so a trailing <br> is found through marks and wrappers.
function lastRenderedLeaf(node: Node): Node | null {
  for (let child = node.lastChild; child; child = child.previousSibling) {
    if (child.nodeType === Node.TEXT_NODE) {
      if (!isCollapsibleText(child)) {
        return child
      }
      continue
    }
    if (!(child instanceof Element)) {
      continue
    }
    const tag = child.tagName.toLowerCase()
    if (tag === 'br' || tag === 'img') {
      return child
    }
    if (tag === 'label' || tag === 'ul' || tag === 'ol') {
      continue
    }
    const leaf = lastRenderedLeaf(child)
    if (leaf) {
      return leaf
    }
  }
  return null
}

function endsWithLineBreak(node: Node): boolean {
  const leaf =
    node instanceof Element && node.tagName.toLowerCase() === 'br' ? node : lastRenderedLeaf(node)
  return (
    leaf instanceof Element &&
    leaf.tagName.toLowerCase() === 'br' &&
    !leaf.hasAttribute(SOFT_BREAK_ATTRIBUTE)
  )
}

// Serialize task label as empty: checkbox chrome is replaced by list writer’s Markdown marker.
export function inlineMarkdown(
  node: Node | null | undefined,
  breaks: InlineLineBreaks = 'newline'
): string {
  if (!node) {
    return ''
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return breaks === 'newline' ? textContent(node) : singleLineText(textContent(node))
  }
  if (!(node instanceof Element)) {
    return ''
  }
  const tag = node.tagName.toLowerCase()
  if (tag === 'br') {
    return lineBreakMarkdown(node, breaks)
  }
  if (tag === 'strong' || tag === 'b') {
    return markMarkdown('**', inlineChildren(node, breaks), breaks)
  }
  if (tag === 'em' || tag === 'i') {
    return markMarkdown('*', inlineChildren(node, breaks), breaks)
  }
  if (tag === 's' || tag === 'del' || tag === 'strike') {
    return markMarkdown('~~', inlineChildren(node, breaks), breaks)
  }
  if (isInlineCode(node)) {
    return codeMarkdown(inlineCodeText(node))
  }
  if (tag === 'a') {
    const href = node.getAttribute('href') ?? ''
    const label = inlineChildren(node, breaks)
    // A bare URL saves as its typed text while it is still unmarked URL text; relabeled or marked text keeps the link.
    const isBareUrl =
      node.getAttribute(BARE_URL_LINK_ATTRIBUTE) === href &&
      node.childElementCount === 0 &&
      /^https?:\/\/[^\s<]+$/.test(label)
    return isBareUrl ? label : `[${label}](${attributeText(node, 'href')}${titleMarkdown(node)})`
  }
  if (tag === 'img') {
    return `![${attributeText(node, 'alt')}](${attributeText(node, 'src')}${titleMarkdown(node)})`
  }
  if (tag === 'label') {
    return ''
  }
  return inlineChildren(node, breaks)
}

export function inlineChildren(element: Element, breaks: InlineLineBreaks = 'newline'): string {
  return inlineNodesMarkdown(element.childNodes, breaks)
}

// Adjacent text nodes are joined before escaping so a `<br>` typed across a node split stays literal.
export function inlineNodesMarkdown(
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks = 'newline'
): string {
  const parts: string[] = []
  let code = ''
  let text = ''
  let whitespace = ''
  let emitted = false
  let previousBlock = false
  let previousEndsWithBreak = false
  const emit = (markdown: string, block: boolean, endsWithBreak: boolean) => {
    if (block || previousBlock) {
      if (emitted && !previousEndsWithBreak) {
        parts.push(LINE_BREAK_TAG)
      }
    } else if (whitespace) {
      parts.push(whitespace)
    }
    whitespace = ''
    const last = parts.at(-1)
    if (last?.endsWith('\\') && /^\*+[^*]+\*+$/.test(markdown)) {
      let start = last.length
      while (last[start - 1] === '\\') {
        start--
      }
      if ((last.length - start) % 2 === 1) {
        parts[parts.length - 1] = `${last}\\`
      }
    }
    parts.push(markdown)
    emitted = true
    previousBlock = block
    previousEndsWithBreak = endsWithBreak
  }
  const flushText = () => {
    if (!text) {
      return
    }
    const value = text.replace(/\u00a0/g, ' ')
    if (breaks === 'newline') {
      emit(value, false, false)
    } else if (breaks === 'item' && /^[ \t\r\n]*$/.test(text)) {
      // Formatting whitespace beside a block draws nothing; between inline runs it is a space.
      whitespace += singleLineText(value)
    } else {
      emit(singleLineText(value), false, false)
    }
    text = ''
  }
  const flushCode = () => {
    if (code) {
      emit(codeMarkdown(code), false, false)
      code = ''
    }
  }
  for (const child of nodes) {
    if (isInlineCode(child)) {
      flushText()
      code += inlineCodeText(child)
      continue
    }
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent) {
        flushCode()
        text += child.textContent
      }
      continue
    }
    const block = breaks === 'item' && child instanceof Element && /^(p|div)$/i.test(child.tagName)
    // Spaces at a block's edges collapse, so they stay out of the line they would now share.
    const markdown = block ? inlineMarkdown(child, breaks).trim() : inlineMarkdown(child, breaks)
    if (!markdown) {
      continue
    }
    flushText()
    flushCode()
    emit(markdown, block, breaks === 'item' && endsWithLineBreak(child))
  }
  flushText()
  flushCode()
  if (whitespace && !previousBlock) {
    parts.push(whitespace)
  }
  return parts.join('')
}
