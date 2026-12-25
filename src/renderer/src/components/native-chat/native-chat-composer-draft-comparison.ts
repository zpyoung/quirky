// How two copies of a composer draft compare, such as the draft now against the one that was sent.

import type { JSONContent } from '@tiptap/react'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage
} from './native-chat-composer-draft-storage'

/** Equal documents count as unchanged even as new objects: an editor applying the stored draft
 *  produces its own copy, which must not read as a change to save. */
export function sameNativeChatComposerDraftDocument(
  left: JSONContent | undefined,
  right: JSONContent | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined && right !== undefined && JSON.stringify(left) === JSON.stringify(right))
  )
}

export function sameNativeChatComposerDraftImages(
  left: readonly NativeChatComposerDraftImage[],
  right: readonly NativeChatComposerDraftImage[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (image, index) =>
        image.id === right[index].id &&
        image.path === right[index].path &&
        image.connectionId === right[index].connectionId &&
        image.unavailableName === right[index].unavailableName
    )
  )
}

/** What was inserted into `sent` to make `text`; null when it was changed any other way. */
function insertedText(text: string, sent: string): string | null {
  let prefix = 0
  while (prefix < sent.length && sent[prefix] === text[prefix]) {
    prefix += 1
  }
  const rest = sent.slice(prefix)
  return text.length < sent.length || !text.endsWith(rest)
    ? null
    : text.slice(prefix, text.length - rest.length)
}

/**
 * What a draft keeps once its send is accepted: anything added since, meaning text inserted into
 * the sent text (typing or a composition begun before the send settled), text `returned` to the
 * draft and images attached meanwhile. Null when the draft was otherwise changed since (replaced,
 * or edited inside the sent text), which is then left as it is.
 */
export function nativeChatComposerDraftLeftAfterSend(
  current: NativeChatComposerDraft,
  sent: NativeChatComposerDraft,
  returned: readonly string[] = []
): NativeChatComposerDraft | null {
  const images = current.images.filter((image) => !sent.images.some((held) => held.id === image.id))
  const typed = returned.reduceRight((head, text) => {
    const at = head.lastIndexOf(`\n\n${text.trimEnd()}`)
    return at === -1 ? head : head.slice(0, at)
  }, current.text)
  // returning text trims the space it follows, which may be the sent text's own
  const trimmed = sent.text.trimEnd()
  if (typed !== current.text) {
    const added = insertedText(typed, sent.text) ?? insertedText(typed, trimmed)
    if (added !== null) {
      const kept = current.text.slice(typed.length)
      return { text: added.trim() === '' ? kept.slice(2) : `${added}${kept}`, images }
    }
  }
  const text =
    insertedText(current.text, sent.text) ??
    (returned.length > 0 ? insertedText(current.text, trimmed) : null)
  return text === null ? null : { text, images }
}
