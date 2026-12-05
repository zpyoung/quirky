import type { PhrasingContent, Root, Text } from 'mdast'
import { SKIP, visit } from 'unist-util-visit'

export const CLAIM_MARKER = /\[\[(checked|relayed):([A-Za-z0-9_-]{1,64})\]\]/g

export type ClaimMarkerKind = 'checked' | 'relayed'

// hast properties the placeholder carries through sanitize to the React component
const NONCE_PROPERTY = 'dataAvatarClaim'
const KIND_PROPERTY = 'dataAvatarClaimKind'
const ID_PROPERTY = 'dataAvatarClaimId'
export const CLAIM_PLACEHOLDER_PROPERTIES = [NONCE_PROPERTY, KIND_PROPERTY, ID_PROPERTY] as const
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
export function createRemarkClaimMarkers(nonce: string) {
  return () => (tree: Root) => {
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
      const parts = splitClaimMarkers(node.value)
      if (!parts.some((part) => part.kind !== 'text')) {
        return
      }
      const replacement: PhrasingContent[] = parts.map((part) =>
        part.kind === 'text'
          ? { type: 'text', value: part.text }
          : {
              type: 'emphasis',
              data: {
                hName: CLAIM_PLACEHOLDER_TAG,
                hProperties: {
                  [NONCE_PROPERTY]: nonce,
                  [KIND_PROPERTY]: part.kind,
                  [ID_PROPERTY]: part.id
                }
              },
              children: [{ type: 'text', value: part.raw }]
            }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parent of a text node holds phrasing content
      ;(parent.children as PhrasingContent[]).splice(index, 1, ...replacement)
      return [SKIP, index + replacement.length]
    })
  }
}
