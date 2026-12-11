import type { InlineCode, Parent, PhrasingContent, Root, Text } from 'mdast'
import {
  distinctNativeChatChipTargets,
  nativeChatChipKey,
  scanNativeChatChips,
  type NativeChatChipSpan,
  type NativeChatChipTarget
} from '../../../../../shared/native-chat-chip-scan'
import { parseCommonMark } from './mdast-parsers'

/** The attribute a prose mention carries from the markdown tree to the inline code component. */
export const CHIP_ATTRIBUTE = 'data-chip'

const SKIPPED_PARENTS = new Set(['link', 'linkReference', 'definition', 'footnoteDefinition'])

/** The chip an inline code span becomes when its whole content is a path or filename, else null. */
export function inlineCodeChip(code: string): NativeChatChipSpan | null {
  return scanNativeChatChips(code, { source: 'inlineCode' })[0] ?? null
}

/** The candidate a path target was written as, which is how `resolveFiles` keys it. */
export function writtenPath(target: Extract<NativeChatChipTarget, { kind: 'path' }>): string {
  return nativeChatChipKey(target).slice('path:'.length)
}

function collect(parent: Root | Parent, found: NativeChatChipSpan[]) {
  for (const child of parent.children) {
    if (child.type === 'text') {
      found.push(...scanNativeChatChips(child.value))
    } else if (child.type === 'inlineCode') {
      const chip = inlineCodeChip(child.value)
      if (chip) {
        found.push(chip)
      }
    } else if ('children' in child && !SKIPPED_PARENTS.has(child.type)) {
      collect(child, found)
    }
  }
}

/**
 * Every distinct chip target written in `markdown` outside fenced code, ordinary inline code, link
 * labels and link targets of any link form, in the order first seen: one batch per message.
 */
export function collectChipTargets(markdown: string): NativeChatChipTarget[] {
  const found: NativeChatChipSpan[] = []
  collect(parseCommonMark(markdown), found)
  return distinctNativeChatChipTargets(found)
}

function split(node: Text): PhrasingContent[] | null {
  const spans = scanNativeChatChips(node.value)
  if (spans.length === 0) {
    return null
  }
  const parts: PhrasingContent[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push({ type: 'text', value: node.value.slice(cursor, span.start) })
    }
    const chip: InlineCode = {
      type: 'inlineCode',
      value: span.text,
      data: { hProperties: { [CHIP_ATTRIBUTE]: nativeChatChipKey(span.target) } }
    }
    parts.push(chip)
    cursor = span.end
  }
  if (cursor < node.value.length) {
    parts.push({ type: 'text', value: node.value.slice(cursor) })
  }
  return parts
}

function walk(parent: Root | Parent) {
  for (let index = 0; index < parent.children.length; index += 1) {
    const child = parent.children[index]
    if (child === undefined) {
      continue
    }
    if (child.type === 'text') {
      const parts = split(child)
      if (parts) {
        parent.children.splice(index, 1, ...parts)
        index += parts.length - 1
      }
    } else if ('children' in child && !SKIPPED_PARENTS.has(child.type)) {
      walk(child)
    }
  }
}

/**
 * Marks issue keys, explicit pull requests, commit hashes and paths in prose as inline code
 * carrying {@link CHIP_ATTRIBUTE}, never inside code or links. A marked mention that does not
 * resolve renders as its original text again.
 */
export function remarkChips() {
  return (tree: Root) => walk(tree)
}
