import type { PhrasingContent, Root, Text } from 'mdast'
import { SKIP, visit } from 'unist-util-visit'

export const CLAIM_MARKER = /\[\[(checked|relayed):([A-Za-z0-9_-]{1,64})\]\]/g
const TERMINAL_LOCATOR = /^term_[0-9a-f]{8}(?:-[0-9a-f-]+)?$/i

export type ClaimMarkerKind = 'checked' | 'relayed'

// hast properties the placeholder carries through sanitize to the React component
const NONCE_PROPERTY = 'dataAvatarClaim'
const KIND_PROPERTY = 'dataAvatarClaimKind'
const ID_PROPERTY = 'dataAvatarClaimId'
const BEFORE_PROPERTY = 'dataAvatarClaimBefore'
const AFTER_PROPERTY = 'dataAvatarClaimAfter'
export const CLAIM_PLACEHOLDER_PROPERTIES = [
  NONCE_PROPERTY,
  KIND_PROPERTY,
  ID_PROPERTY,
  BEFORE_PROPERTY,
  AFTER_PROPERTY
] as const

const TRAILING_SPACE = /[ \t]+$/
const LEADING_PUNCTUATION = /^[.,;:!?)\]]+/
export const CLAIM_PLACEHOLDER_TAG = 'data'

/** Splits text into plain runs and claim markers, in order. */
export function splitClaimMarkers(
  text: string
): ({ kind: 'text'; text: string } | { kind: ClaimMarkerKind; id: string; raw: string })[] {
  const parts: (
    | { kind: 'text'; text: string }
    | { kind: ClaimMarkerKind; id: string; raw: string }
  )[] = []
  let cursor = 0
  for (const match of text.matchAll(CLAIM_MARKER)) {
    const start = match.index ?? 0
    if (start > cursor) {
      parts.push({ kind: 'text', text: text.slice(cursor, start) })
    }
    parts.push({
      kind: match[1] === 'checked' ? 'checked' : 'relayed',
      id: match[2],
      raw: match[0]
    })
    cursor = start + match[0].length
  }
  if (cursor < text.length) {
    parts.push({ kind: 'text', text: text.slice(cursor) })
  }
  return parts
}

type MarkerPart = { kind: ClaimMarkerKind; id: string; raw: string; before: string; after: string }

/**
 * Gives each marker the spaces before it and the punctuation right after it, taken out of the
 * neighbouring text: a marker that draws nothing leaves no gap, and a chip keeps its period.
 */
export function withMarkerEdges(
  parts: ReturnType<typeof splitClaimMarkers>
): ({ kind: 'text'; text: string } | MarkerPart)[] {
  const out: ({ kind: 'text'; text: string } | MarkerPart)[] = []
  for (const part of parts) {
    if (part.kind === 'text') {
      const marker = out.at(-1)
      const after =
        marker !== undefined && marker.kind !== 'text'
          ? (LEADING_PUNCTUATION.exec(part.text)?.[0] ?? '')
          : ''
      if (marker !== undefined && marker.kind !== 'text') {
        marker.after = after
      }
      out.push({ kind: 'text', text: part.text.slice(after.length) })
      continue
    }
    const last = out.at(-1)
    const before = last?.kind === 'text' ? (TRAILING_SPACE.exec(last.text)?.[0] ?? '') : ''
    if (last?.kind === 'text') {
      last.text = last.text.slice(0, last.text.length - before.length)
    }
    out.push({ ...part, before, after: '' })
  }
  return out.filter((part) => part.kind !== 'text' || part.text.length > 0)
}

function mergeAdjacentText(children: PhrasingContent[]): void {
  for (let index = children.length - 1; index > 0; index -= 1) {
    const current = children[index]
    const before = children[index - 1]
    if (current.type === 'text' && before.type === 'text') {
      before.value += current.value
      children.splice(index, 1)
    }
  }
}

/**
 * Turns `[[checked:<id>]]` and `[[relayed:<id>]]` in prose into placeholders stamped with this
 * reply's nonce, keeping the marker as the placeholder's text. Code keeps its markers as written.
 */
export function createRemarkClaimMarkers(nonce: string, agentNames: readonly string[] = []) {
  return () => (tree: Root) => {
    visit(tree, 'inlineCode', (node, index, parent) => {
      if (!parent || index === undefined || !TERMINAL_LOCATOR.test(node.value)) {
        return
      }
      const before = parent.children[index - 1]
      const namedAgent =
        before?.type === 'text' &&
        agentNames.some((name) => {
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          return new RegExp(`(?:^|\\s)${escaped}\\s+at\\s+$`, 'i').test(before.value)
        })
      if (before?.type === 'text' && namedAgent) {
        before.value = before.value.replace(/\s+at\s+$/, '')
        parent.children.splice(index, 1)
        return [SKIP, index]
      }
      parent.children.splice(index, 1, {
        type: 'emphasis',
        data: {
          hName: CLAIM_PLACEHOLDER_TAG,
          hProperties: {
            [NONCE_PROPERTY]: nonce,
            [KIND_PROPERTY]: 'terminal',
            [ID_PROPERTY]: node.value
          }
        },
        children: [node]
      })
      return [SKIP, index + 1]
    })
    // gfm can swallow an adjacent claim into an autolink, leaving its closing brackets outside
    visit(tree, 'link', (node, index, parent) => {
      const label = node.children.length === 1 ? node.children[0] : undefined
      if (!parent || index === undefined || label?.type !== 'text') {
        return
      }
      const marker = /\.?\[\[(?:checked|relayed):[A-Za-z0-9_-]{0,64}(?:\]\])?$/.exec(label.value)
      if (!marker) {
        return
      }
      const urlStart = node.url.search(/(?:\[\[|%5B%5B)(?:checked|relayed):/i)
      if (urlStart === -1) {
        return
      }
      node.url = node.url.slice(0, urlStart).replace(/\.$/, '')
      label.value = label.value.slice(0, marker.index)
      parent.children.splice(index + 1, 0, { type: 'text', value: marker[0] })
    })
    // an unmatched `[` splits a text run, so a marker can arrive in pieces
    visit(tree, (node) => {
      if ('children' in node && node.type !== 'root' && Array.isArray(node.children)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only phrasing parents hold text children, and merging text keeps them phrasing
        mergeAdjacentText(node.children as PhrasingContent[])
      }
    })
    visit(tree, 'text', (node: Text, index, parent) => {
      if (!parent || index === undefined || !node.value.includes('[[')) {
        return
      }
      node.value = node.value.replace(/[ \t]*\[\[(?:checked|relayed):[A-Za-z0-9_-]{0,64}$/, '')
      const parts = splitClaimMarkers(node.value)
      if (!parts.some((part) => part.kind !== 'text')) {
        return
      }
      const replacement: PhrasingContent[] = withMarkerEdges(parts).map((part) =>
        part.kind === 'text'
          ? { type: 'text', value: part.text }
          : {
              type: 'emphasis',
              data: {
                hName: CLAIM_PLACEHOLDER_TAG,
                hProperties: {
                  [NONCE_PROPERTY]: nonce,
                  [KIND_PROPERTY]: part.kind,
                  [ID_PROPERTY]: part.id,
                  [BEFORE_PROPERTY]: part.before,
                  [AFTER_PROPERTY]: part.after
                }
              },
              children: [{ type: 'text', value: `${part.before}${part.raw}${part.after}` }]
            }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parent of a text node holds phrasing content
      ;(parent.children as PhrasingContent[]).splice(index, 1, ...replacement)
      return [SKIP, index + replacement.length]
    })
  }
}
