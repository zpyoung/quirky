import { normalizeSoftBreaks } from '@/components/editor/rich-markdown-normalize'
import { serializeRichMarkdownForReconcile } from '@/components/editor/rich-markdown-reconcile-serializer'
import {
  reconcileSerializedMarkdown,
  restoreMarkdownSourceEol
} from '@/components/editor/rich-markdown-source-reconcile'

function serializeLikeGitHubComposer(markdown: string): string | null {
  return serializeRichMarkdownForReconcile(markdown, {
    normalizeLoadedDocument: normalizeSoftBreaks
  })
}

/** Carries text edited in GitHubMarkdownComposer back into the body it was loaded from. */
export function reconcileGitHubComposerMarkdown(originalSource: string, edited: string): string {
  const baseCanonical = serializeLikeGitHubComposer(originalSource)
  if (baseCanonical === null) {
    return edited
  }
  try {
    return reconcileSerializedMarkdown({
      originalSource,
      baseCanonical,
      edited,
      roundTrip: serializeLikeGitHubComposer
    })
  } catch (error) {
    console.error('[github] markdown reconcile failed; saving canonical output', error)
    return restoreMarkdownSourceEol(edited, originalSource)
  }
}
