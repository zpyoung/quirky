/** A node's text with non-breaking spaces turned back into the spaces the source wrote. */
export function textContent(node: Node): string {
  return (node.textContent ?? '').replace(/ /g, ' ')
}

function markedText(delimiter: string, text: string): string {
  const body = text.trim()
  if (!body) {
    return text
  }
  const start = text.length - text.trimStart().length
  return `${text.slice(0, start)}${delimiter}${body}${delimiter}${text.slice(start + body.length)}`
}

/**
 * One node of the editable surface as inline markdown.
 *
 * A task item's `<label>` is the checkbox's chrome rather than content, so it serializes to
 * nothing and the list writer supplies the marker instead.
 */
export function inlineMarkdown(node: Node | null | undefined): string {
  if (!node) {
    return ''
  }
  if (node.nodeType === Node.TEXT_NODE) {
    return textContent(node)
  }
  if (!(node instanceof Element)) {
    return ''
  }
  const tag = node.tagName.toLowerCase()
  if (tag === 'br') {
    return '\n'
  }
  if (tag === 'strong' || tag === 'b') {
    return markedText('**', inlineChildren(node))
  }
  if (tag === 'em' || tag === 'i') {
    return markedText('*', inlineChildren(node))
  }
  if (tag === 's' || tag === 'del' || tag === 'strike') {
    return markedText('~~', inlineChildren(node))
  }
  if (tag === 'code' && node.parentElement && node.parentElement.tagName.toLowerCase() !== 'pre') {
    return `\`${textContent(node)}\``
  }
  if (tag === 'a') {
    return `[${inlineChildren(node)}](${node.getAttribute('href') ?? ''})`
  }
  if (tag === 'img') {
    return `![${node.getAttribute('alt') ?? ''}](${node.getAttribute('src') ?? ''})`
  }
  if (tag === 'label') {
    return ''
  }
  return inlineChildren(node)
}

export function inlineChildren(element: Element): string {
  let markdown = ''
  for (const child of element.childNodes) {
    const part = inlineMarkdown(child)
    if (part.startsWith('*') && markdown.endsWith('\\') && !textContent(child).startsWith('*')) {
      let start = markdown.length
      while (markdown[start - 1] === '\\') {
        start--
      }
      if ((markdown.length - start) % 2 === 1) {
        markdown += '\\'
      }
    }
    markdown += part
  }
  return markdown
}
