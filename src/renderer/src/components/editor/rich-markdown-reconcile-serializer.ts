import { Editor } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import {
  createRichMarkdownHtmlSuperscriptLinkContext,
  type RichMarkdownHtmlSuperscriptLinkContext
} from './rich-markdown-html-superscript-link-context'
import {
  setRichMarkdownImageResolverContext,
  type RichMarkdownImageResolverContext
} from './rich-markdown-image-context'

export type RichMarkdownReconcileSerializerContext = {
  /** Omit when the mounted editor does not parse superscript links. */
  htmlSuperscriptLinkContext?: RichMarkdownHtmlSuperscriptLinkContext
  imageResolverContext?: RichMarkdownImageResolverContext
  /** What the mounted editor runs after loading content, or null for nothing. */
  normalizeLoadedDocument: ((editor: Editor) => void) | null
}

/**
 * Re-serializes markdown through a throwaway editor that REPLICATES the mounted
 * editor's post-load state: same extension set, the file's own superscript-link
 * classification context, its image resolver context, and its load normalization.
 * Reconciliation's safety re-parse must match the live getMarkdown() output, or
 * docs with empty list items / local images / superscript links would spuriously
 * mismatch and silently fall back to canonical. Returns null if serialization throws.
 */
export function serializeRichMarkdownForReconcile(
  content: string,
  {
    htmlSuperscriptLinkContext,
    imageResolverContext,
    normalizeLoadedDocument
  }: RichMarkdownReconcileSerializerContext
): string | null {
  try {
    const codec = createRichMarkdownEditorCodec()
    // Why: mirror the live editor's link classification (sourceOwner/paths drive
    // whether a link serializes as a superscript link) via a fresh context built
    // from the live snapshot, without subscribing to the live editor's context.
    const context = htmlSuperscriptLinkContext
      ? createRichMarkdownHtmlSuperscriptLinkContext(htmlSuperscriptLinkContext.getSnapshot())
      : undefined
    const htmlSuperscriptLinks = context !== undefined
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({
        codec,
        htmlSuperscriptLinks,
        htmlSuperscriptLinkContext: context
      }),
      content: encodeRawMarkdownHtmlForRichEditor(content, codec, { htmlSuperscriptLinks }),
      contentType: 'markdown',
      onBeforeCreate: ({ editor: nextEditor }) => {
        if (imageResolverContext) {
          setRichMarkdownImageResolverContext(nextEditor, imageResolverContext)
        }
      }
    })
    try {
      normalizeLoadedDocument?.(editor)
      return editor.getMarkdown()
    } finally {
      editor.destroy()
    }
  } catch {
    return null
  }
}
