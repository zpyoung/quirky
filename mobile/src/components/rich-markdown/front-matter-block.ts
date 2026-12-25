import {
  extractFrontMatter,
  markdownFrontMatterInner,
  prependFrontMatter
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
  // Blank lines above the body stay with the header, so emptying the body keeps them.
  const blankLines = /^(?:[ \t]*\r?\n)*/.exec(frontMatter.body)?.[0] ?? ''
  const header = frontMatter.raw + blankLines
  const body = frontMatter.body.slice(blankLines.length)
  const block = scope.getDocument().createElement('pre')
  block.className = 'front-matter'
  block.dataset.language = 'Front matter'
  block.textContent = markdownFrontMatterInner(frontMatter)
  // Outside the surface, so no caret, Backspace or command can reach it.
  editorElement(scope).before(block)
  scope.frontMatter = {
    block,
    join: (edited) => {
      if (edited === body) {
        return markdown
      }
      if (!edited.trim()) {
        return header
      }
      // With no body loaded, the file's final newline is the header's own.
      const finalNewline = body ? '' : (/\r?\n$/.exec(header)?.[0] ?? '')
      return prependFrontMatter(header, edited + finalNewline)
    }
  }
  return body
}
