import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const reviewMarkdown = unified().use(remarkParse)

/** False for review summaries whose body is empty or only HTML comments (hidden bot metadata). */
export function hasVisibleReviewBody(body: string | null | undefined): boolean {
  if (!body?.trim()) {
    return false
  }
  if (!body.includes('<!--')) {
    return true
  }
  const hasVisibleNode = (node: Nodes): boolean => {
    if ('children' in node) {
      return node.children.some(hasVisibleNode)
    }
    if (node.type === 'html') {
      return Boolean(node.value.replace(/<!--[\s\S]*?-->/g, '').trim())
    }
    return node.type !== 'text' || Boolean(node.value.trim())
  }
  return reviewMarkdown.parse(body).children.some(hasVisibleNode)
}
