import {
  extractFrontMatter,
  frontMatterRichEditing,
  markdownFrontMatterInner
} from '../../../../src/shared/markdown-frontmatter'
import { editorElement } from './editor-surface'
import type { RichMarkdownEditorScope } from './document-scope'

/** A document's front matter while its body is edited: shown above the surface, saved unchanged. */
export type HeldFrontMatter = {
  block: HTMLElement
  /** The whole document again, from the body as the surface now holds it. */
  join: (body: string) => string
}

/** Takes the front matter out of the document and shows it, returning the body left to edit. */
export function holdFrontMatter(scope: RichMarkdownEditorScope, markdown: string): string {
  scope.frontMatter?.block.remove()
  scope.frontMatter = null
  const frontMatter = extractFrontMatter(markdown)
  if (!frontMatter) {
    return markdown
  }
  const editing = frontMatterRichEditing(frontMatter)
  // The serializer drops blank lines at the start of the body, so they are kept with the header.
  const blankLines = /^(?:[ \t]*\r?\n)*/.exec(editing.body)?.[0] ?? ''
  const block = scope.getDocument().createElement('pre')
  block.className = 'front-matter'
  block.dataset.language = 'Front matter'
  block.textContent = markdownFrontMatterInner(frontMatter)
  // Outside the surface, so no caret, Backspace or command can reach it.
  editorElement(scope).before(block)
  scope.frontMatter = { block, join: (body) => editing.join(blankLines + body) }
  return editing.body
}
