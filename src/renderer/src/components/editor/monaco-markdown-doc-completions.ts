import type { OnMount } from '@monaco-editor/react'
import type { IDisposable, editor } from 'monaco-editor'
import type { MarkdownDocument } from '../../../../shared/filesystem-entry-types'
import { composeQuickOpenText } from '../../../../shared/quick-open-path-search'
import {
  getMarkdownDocCompletionContext,
  getMarkdownDocCompletionDocuments
} from './markdown-doc-completions'

type MonacoApi = Parameters<OnMount>[1]

let provider: IDisposable | null = null
let providerMonaco: MonacoApi = null
let documentsByModel = new WeakMap<editor.ITextModel, MarkdownDocument[]>()
const filterTextByDocument = new WeakMap<MarkdownDocument, string>()

export function ensureMarkdownDocCompletionProvider(monaco: MonacoApi): void {
  // Why: if Monaco was torn down and re-created (e.g. window reload), the old
  // provider reference is stale. Detect this by checking whether the Monaco
  // instance changed and re-register.
  if (provider && providerMonaco === monaco) {
    return
  }
  if (provider) {
    provider.dispose()
    documentsByModel = new WeakMap()
  }
  providerMonaco = monaco

  provider = monaco.languages.registerCompletionItemProvider('markdown', {
    triggerCharacters: ['['],
    provideCompletionItems(model, position) {
      const line = model.getLineContent(position.lineNumber)
      const context = getMarkdownDocCompletionContext(line.slice(0, position.column - 1))
      if (!context) {
        return { suggestions: [] }
      }

      const documents = documentsByModel.get(model) ?? []
      const hasClosingBrackets = line.startsWith(']]', position.column - 1)
      const range = {
        startLineNumber: position.lineNumber,
        startColumn: position.column - context.partial.length,
        endLineNumber: position.lineNumber,
        endColumn: position.column
      }

      return {
        suggestions: getMarkdownDocCompletionDocuments(documents, context.partial).map(
          (document) => {
            let filterText = filterTextByDocument.get(document)
            if (filterText === undefined) {
              const composedName = composeQuickOpenText(document.name)
              // Monaco also matches the stored spelling; NFC text is an additional key.
              filterText =
                composedName === document.name ? document.name : `${document.name} ${composedName}`
              filterTextByDocument.set(document, filterText)
            }
            return {
              label: document.name,
              filterText,
              kind: monaco.languages.CompletionItemKind.File,
              detail: document.relativePath,
              insertText: hasClosingBrackets ? document.name : `${document.name}]]`,
              range
            }
          }
        )
      }
    }
  })
}

export function setMarkdownDocCompletionDocuments(
  model: editor.ITextModel,
  documents: MarkdownDocument[]
): void {
  documentsByModel.set(model, documents)
}

export function clearMarkdownDocCompletionDocuments(model: editor.ITextModel): void {
  documentsByModel.delete(model)
}
