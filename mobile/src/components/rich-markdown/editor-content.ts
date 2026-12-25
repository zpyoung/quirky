import { detectDominantEol } from '../../../../src/shared/markdown-line-endings'
import { holdFrontMatter } from './front-matter-block'
import { recordMarkdownSource, surfaceMarkdown } from './markdown-source-blocks'
import { markdownToHtml, type MarkdownLineSpan } from './markdown-to-html'
import { post } from './host-bridge'
import { editorElement } from './editor-surface'
import type { RichMarkdownEditorScope } from './document-scope'

/** The document as markdown: front matter and untouched blocks as loaded, blank blocks dropped. */
export function currentMarkdown(scope: RichMarkdownEditorScope): string {
  const body = surfaceMarkdown(editorElement(scope), scope.source)
  return scope.frontMatter ? scope.frontMatter.join(body) : body
}

/** A checkbox the user could move under a read-only document would record nothing, so it cannot. */
export function syncTaskCheckboxesDisabled(scope: RichMarkdownEditorScope) {
  editorElement(scope)
    .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    .forEach((input) => {
      input.disabled = !scope.editable
    })
}

/**
 * Tells the host what the surface now holds, under the generation it was given.
 *
 * The generation goes back out untouched so the host can drop a change that crossed with content
 * it had already replaced. The document's own rewrites are not changes, which is what
 * `suppressInput` says.
 */
export function emitChange(scope: RichMarkdownEditorScope) {
  if (scope.suppressInput || !scope.editable) {
    return
  }
  scope.clearTimer(scope.inputTimer)
  const pendingGeneration = scope.documentGeneration
  scope.lastMarkdown = currentMarkdown(scope)
  post(scope, { type: 'change', markdown: scope.lastMarkdown, generation: pendingGeneration })
}

export function setMarkdown(scope: RichMarkdownEditorScope, markdown: string, generation: number) {
  scope.clearTimer(scope.inputTimer)
  scope.documentGeneration = Number(generation) || 0
  scope.suppressInput = true
  // Why: replacing innerHTML detaches the remembered caret's nodes.
  scope.savedSelectionRange = null
  scope.selectionDroppedOnBlur = false
  scope.lastMarkdown = String(markdown || '')
  const body = holdFrontMatter(scope, scope.lastMarkdown)
  const editor = editorElement(scope)
  const spans: MarkdownLineSpan[] = []
  editor.innerHTML = markdownToHtml(scope, body, false, spans)
  syncTaskCheckboxesDisabled(scope)
  // A body with no line break of its own takes the front matter's.
  const eol = detectDominantEol(body.includes('\n') ? body : scope.lastMarkdown)
  scope.source = recordMarkdownSource(editor, body, spans, eol)
  scope.suppressInput = false
}

/**
 * Takes back the pending input timer, which is the one thing the document owns that outlives it.
 *
 * A listener comes off with the element it was on, but a scheduled callback holds the scope and
 * fires into a document nobody is looking at any more — posting a change to a host that has
 * unmounted the editor, under the generation of content it has replaced. Nothing schedules the
 * handle today; it is cancelled here because the day something does, this is where the cancel has
 * to already be.
 */
export function stopEditorContent(scope: RichMarkdownEditorScope) {
  scope.clearTimer(scope.inputTimer)
  scope.inputTimer = null
}

export function setEditable(scope: RichMarkdownEditorScope, editable: boolean) {
  scope.editable = Boolean(editable)
  editorElement(scope).setAttribute('contenteditable', scope.editable ? 'true' : 'false')
  syncTaskCheckboxesDisabled(scope)
}
