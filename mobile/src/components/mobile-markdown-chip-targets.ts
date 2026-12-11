import type { Nodes } from 'mdast'
import {
  distinctNativeChatChipTargets,
  scanNativeChatChips,
  type NativeChatChipSpan,
  type NativeChatChipTarget
} from '../../../src/shared/native-chat-chip-scan'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

const SKIPPED = new Set(['link', 'linkReference', 'definition', 'footnoteDefinition'])

function collect(node: Nodes, found: NativeChatChipSpan[]): void {
  if (node.type === 'text') {
    found.push(...scanNativeChatChips(node.value))
    return
  }
  if ('children' in node && !SKIPPED.has(node.type)) {
    for (const child of node.children) {
      collect(child, found)
    }
  }
}

/**
 * The distinct issue, pull request and commit targets `MobileMarkdown` could draw as chips for
 * `source`, first-seen order: one lookup batch per message. Code, math and links never contribute,
 * and paths are left to the file opener.
 */
export function collectMobileMarkdownChipTargets(
  source: string
): Exclude<NativeChatChipTarget, { kind: 'path' }>[] {
  const found: NativeChatChipSpan[] = []
  collect(parseMobileMarkdownTree(source, false), found)
  return distinctNativeChatChipTargets(found).filter(
    (target): target is Exclude<NativeChatChipTarget, { kind: 'path' }> => target.kind !== 'path'
  )
}
