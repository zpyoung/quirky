import type { Node } from 'jsonc-parser'

/** Match JSONC value parsing: the last property with a name is the active one. */
export function findActiveJsonNode(
  tree: Node | undefined,
  path: readonly string[]
): Node | undefined {
  let node = tree
  for (const key of path) {
    node =
      node?.type === 'object'
        ? node.children?.findLast((property) => property.children?.[0]?.value === key)
            ?.children?.[1]
        : undefined
  }
  return node
}

function skipTrivia(text: string, index: number): number {
  let at = index
  while (at < text.length) {
    if (/\s/.test(text.charAt(at))) {
      at += 1
    } else if (text.startsWith('//', at)) {
      const end = text.indexOf('\n', at)
      at = end === -1 ? text.length : end
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2)
      at = end === -1 ? text.length : end + 2
    } else {
      break
    }
  }
  return at
}

/** Widens [start, end) to its whole lines when nothing else shares them. */
function wholeLines(text: string, start: number, end: number): [number, number] {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', end)
  const lineEnd = newline === -1 ? text.length : newline + 1
  const before = text.slice(lineStart, start)
  const after = text.slice(end, lineEnd)
  return before.trim() === '' && after.trim() === '' ? [lineStart, lineEnd] : [start, end]
}

/**
 * Removes `node`, an object property or array element, with one separating comma, keeping the
 * comments around it. `previous` is its preceding sibling, whose comma goes when `node` is last.
 */
export function removeJsonNode(text: string, node: Node, previous: Node | undefined): string {
  const start = node.offset
  const end = node.offset + node.length
  const afterValue = skipTrivia(text, end)
  if (text.charAt(afterValue) === ',' || !previous) {
    const comma = text.charAt(afterValue) === ',' ? afterValue : -1
    // a comment between the value and its comma stays; only the comma itself goes
    const commentBeforeComma = comma !== -1 && text.slice(end, comma).trim() !== ''
    const [from, lineEnd] = wholeLines(
      text,
      start,
      comma === -1 || commentBeforeComma ? end : comma + 1
    )
    let to = lineEnd
    while (from === start && (text.charAt(to) === ' ' || text.charAt(to) === '\t')) {
      to += 1
    }
    return commentBeforeComma
      ? text.slice(0, from) + text.slice(to, comma) + text.slice(comma + 1)
      : text.slice(0, from) + text.slice(to)
  }
  const comma = skipTrivia(text, previous.offset + previous.length)
  if (text.charAt(comma) !== ',') {
    return text
  }
  if (/^\s*$/.test(text.slice(comma + 1, start))) {
    return text.slice(0, comma) + text.slice(end)
  }
  const [from, to] = wholeLines(text, start, end)
  return text.slice(0, comma) + text.slice(comma + 1, from) + text.slice(to)
}
