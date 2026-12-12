import { useEffect, useMemo, useState } from 'react'
import type { Nodes } from 'mdast'
import {
  distinctNativeChatChipTargets,
  nativeChatChipKey,
  scanNativeChatChips,
  type NativeChatChipSpan,
  type NativeChatChipTarget
} from '../../../src/shared/native-chat-chip-scan'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'
import type { MobileMarkdownChips } from './mobile-markdown-inline'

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

export type MobileMarkdownChipAssets = {
  resolveChips: (targets: readonly NativeChatChipTarget[]) => Promise<Record<string, boolean>>
  openChip: (target: NativeChatChipTarget) => void
}

type chipCache = {
  resolved: Map<string, boolean>
  pending: Map<string, Promise<void>>
}

// One cache per assets instance, shared by every message: a mention repeated across the
// transcript is looked up once, and a new instance (another workspace or host) starts empty,
// so a late answer for the old scope can never land in the new one.
const chipCaches = new WeakMap<MobileMarkdownChipAssets, chipCache>()

function chipCacheFor(assets: MobileMarkdownChipAssets): chipCache {
  let cache = chipCaches.get(assets)
  if (!cache) {
    cache = { resolved: new Map(), pending: new Map() }
    chipCaches.set(assets, cache)
  }
  return cache
}

/**
 * The chips `MobileMarkdown` draws for `source` once `assets` has verified its mentions.
 * While a lookup is in flight — and forever, when it refuses or cannot answer — the mention
 * stays plain text. Disabled while the text is still growing, so a half-typed mention is
 * never looked up.
 */
export function useMobileMarkdownChips(
  source: string,
  assets: MobileMarkdownChipAssets | undefined,
  enabled: boolean
): MobileMarkdownChips | undefined {
  const [version, setVersion] = useState(0)
  const targets = useMemo(
    () => (enabled && assets ? collectMobileMarkdownChipTargets(source) : []),
    [enabled, assets, source]
  )
  useEffect(() => {
    if (!assets || targets.length === 0) {
      return
    }
    const cache = chipCacheFor(assets)
    const missing = targets.filter((target) => {
      const key = nativeChatChipKey(target)
      return !cache.resolved.has(key) && !cache.pending.has(key)
    })
    let live = true
    const waiting: Promise<void>[] = []
    if (missing.length > 0) {
      const batch: Promise<void> = assets.resolveChips(missing).then(
        (result) => {
          for (const target of missing) {
            const key = nativeChatChipKey(target)
            cache.resolved.set(key, result[key] === true)
            cache.pending.delete(key)
          }
        },
        () => {
          for (const target of missing) {
            cache.pending.delete(nativeChatChipKey(target))
          }
        }
      )
      for (const target of missing) {
        cache.pending.set(nativeChatChipKey(target), batch)
      }
      waiting.push(batch)
    }
    for (const target of targets) {
      const pending = cache.pending.get(nativeChatChipKey(target))
      if (pending && !waiting.includes(pending)) {
        waiting.push(pending)
      }
    }
    if (waiting.length === 0) {
      return
    }
    void Promise.allSettled(waiting).then(() => {
      if (live) {
        setVersion((value) => value + 1)
      }
    })
    return () => {
      live = false
    }
  }, [assets, targets])
  return useMemo(() => {
    if (!assets || targets.length === 0) {
      return undefined
    }
    const cache = chipCacheFor(assets)
    return {
      isResolved: (target: NativeChatChipTarget) =>
        cache.resolved.get(nativeChatChipKey(target)) === true,
      open: (target: NativeChatChipTarget) => assets.openChip(target)
    }
    // version changes when a lookup settles and fills the cache
  }, [assets, targets, version])
}
