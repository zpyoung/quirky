// What a report may say in words: text that stays text wherever a chat draws it.

import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { looksLikeCredential } from '../credential-like-text'
import { NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER } from '../native-chat-visual-directive'

const reportMarkdown = unified().use(remarkParse).use(remarkGfm)

const NO_LINKS = 'must not contain links or images'
const NOT_IN_SUMMARY: Partial<Record<Nodes['type'], string>> = {
  html: 'must not contain HTML; put code in backticks',
  link: NO_LINKS,
  linkReference: NO_LINKS,
  image: NO_LINKS,
  imageReference: NO_LINKS,
  definition: NO_LINKS,
  footnoteReference: NO_LINKS,
  footnoteDefinition: NO_LINKS,
  table: 'must be plain sentences; put tables in sections',
  code: 'must be plain sentences; put code in sections'
}

/** `Map<string>` is prose about code, though Markdown reads its end as a tag. */
function isTypeArgument(value: string, before: string): boolean {
  return /\w$/.test(before) && /^<(?!(?:br|hr|wbr|img|script|style)>)[a-z]\w*>$/i.test(value)
}

/** The chat draws a report's summary as an ordinary reply; this is what would be more than text there. */
export function proseProblems(summary: string): string[] {
  const problems = new Set<string>()
  const check = (node: Nodes): void => {
    const refusal = NOT_IN_SUMMARY[node.type]
    const before = summary.slice(0, node.position?.start.offset)
    if (refusal && !(node.type === 'html' && isTypeArgument(node.value, before))) {
      problems.add(refusal)
    } else if (node.type === 'text' && /[a-z][a-z0-9+.-]*:\/\/|\bwww\./i.test(node.value)) {
      problems.add(NO_LINKS)
    }
    if ('children' in node) {
      node.children.forEach(check)
    }
  }
  check(reportMarkdown.parse(summary))
  if (summary.includes(NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER)) {
    problems.add('must not contain a visual directive')
  }
  return [...problems]
}

/** Line breaks and control characters, and the marks that turn the order of letters around. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u

/** What keeps `text` from being one plain line of a template. */
export function lineProblems(text: string): string[] {
  return [
    ...(NOT_ONE_LINE.test(text) ? ['must be one line; leave logs and code out'] : []),
    ...(looksLikeCredential(text) ? ['looks like it holds a password or key'] : []),
    ...proseProblems(text)
  ]
}
