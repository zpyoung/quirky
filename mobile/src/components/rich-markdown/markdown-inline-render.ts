import { escapeAttr, escapeHtml, isSafeUrl } from './markdown-escaping'

/**
 * One line of markdown as inline markup: images, code, strikethrough, emphasis, links and bare
 * URLs, with everything between them escaped.
 *
 * The pattern is built per call rather than shared: it is a global regex read with `exec`, so a
 * module-level one would carry its `lastIndex` into the next call — and this function recurses
 * into its own matches, so the next call is usually itself.
 */
export function renderInline(text: string, insideLink = false): string {
  const pattern = insideLink
    ? /(\\[\\*_]|!\[[^\]\n]*\]\([^)]+\)|`[^`]+`|~~[^~]+~~|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_)/g
    : /(\\[\\*_]|!\[[^\]\n]*\]\([^)]+\)|`[^`]+`|~~[^~]+~~|\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|\[(?:!\[[^[\]\n]*\]\([^)]+\)|[^[\]\n!]|!(?!\[))+\]\([^)]+\)|https?:\/\/[^\s<]+)/g
  let output = ''
  let lastIndex = 0
  let match = pattern.exec(text)
  while (match !== null) {
    const token = match[0]
    if (/^[*_~]/.test(token)) {
      const delimiter = token[0]
      const width = delimiter === token[1] ? 2 : 1
      if (/\s/.test(token.charAt(width)) || /\s/.test(token.charAt(token.length - width - 1))) {
        let next = match.index + width
        while (text[next] === delimiter) {
          next++
        }
        pattern.lastIndex = next
        match = pattern.exec(text)
        continue
      }
    }
    output += escapeHtml(text.slice(lastIndex, match.index))
    const image = token.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
    const link = token.match(/^\[((?:!\[[^[\]\n]*\]\([^)]+\)|[^[\]\n!]|!(?!\[))+)\]\(([^)]+)\)$/)
    const imageUrl = image?.[2]
    const linkUrl = link?.[2]
    if (token.startsWith('\\')) {
      output += token
    } else if (imageUrl && isSafeUrl(imageUrl)) {
      output += `<img src="${escapeAttr(imageUrl)}" alt="${escapeAttr(image?.[1] ?? '')}" />`
    } else if (linkUrl && isSafeUrl(linkUrl)) {
      output += `<a href="${escapeAttr(linkUrl)}">${renderInline(link?.[1] ?? '', true)}</a>`
    } else if (/^https?:\/\//i.test(token)) {
      output += `<a href="${escapeAttr(token)}">${escapeHtml(token)}</a>`
    } else if (token.startsWith('`')) {
      output += `<code>${escapeHtml(token.slice(1, -1))}</code>`
    } else if (token.startsWith('~~')) {
      output += `<s>${renderInline(token.slice(2, -2), insideLink)}</s>`
    } else if (token.startsWith('**') || token.startsWith('__')) {
      output += `<strong>${renderInline(token.slice(2, -2), insideLink)}</strong>`
    } else if (image || link) {
      output += escapeHtml(token)
    } else {
      output += `<em>${renderInline(token.slice(1, -1), insideLink)}</em>`
    }
    lastIndex = pattern.lastIndex
    match = pattern.exec(text)
  }
  return output + escapeHtml(text.slice(lastIndex))
}
