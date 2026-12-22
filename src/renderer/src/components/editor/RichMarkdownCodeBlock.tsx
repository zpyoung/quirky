import React, { useCallback, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { NodeViewContent, NodeViewWrapper } from '@tiptap/react'
import type { NodeViewProps } from '@tiptap/react'
import { Copy, Check } from 'lucide-react'
import MermaidBlock from './MermaidBlock'
import { useMermaidDiagramExpand } from './use-mermaid-diagram-expand'
import { translate } from '@/i18n/i18n'
import {
  getCodeBlockLanguageLabel,
  getCodeBlockLanguages,
  isKnownCodeBlockLanguage
} from './rich-markdown-code-block-languages'
import { useClipboardTextCopyFeedback } from '@/hooks/use-clipboard-text-copy-feedback'

export function RichMarkdownCodeBlock({
  node,
  updateAttributes
}: NodeViewProps): React.JSX.Element {
  useTranslation()
  const language = (node.attrs.language as string) || ''
  const { copyText, status } = useClipboardTextCopyFeedback(node.textContent)
  const copied = status === 'copied'
  // Why: ProseMirror renders every node view in the document, so eagerly
  // mounting the full language list cost ~25 <option> elements per code block —
  // in a large document that dwarfs the prose DOM and slows every keystroke.
  const [languageListMounted, setLanguageListMounted] = useState(false)
  const expandMermaidDiagram = useMermaidDiagramExpand()

  const isMermaid = language === 'mermaid'

  const mountLanguageList = useCallback(() => {
    if (languageListMounted) {
      return
    }
    // Why: the native popup opens as this same discrete event's default action,
    // so the list must be in the DOM before React's normal flush would land.
    flushSync(() => setLanguageListMounted(true))
  }, [languageListMounted])

  const onChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      updateAttributes({ language: e.target.value })
    },
    [updateAttributes]
  )

  return (
    <NodeViewWrapper className="rich-markdown-code-block-wrapper">
      <select
        className="rich-markdown-code-block-lang"
        contentEditable={false}
        value={language}
        onChange={onChange}
        onMouseDown={mountLanguageList}
        onFocus={mountLanguageList}
      >
        {languageListMounted ? (
          getCodeBlockLanguages().map((lang) => (
            <option key={lang.value} value={lang.value}>
              {lang.label}
            </option>
          ))
        ) : (
          // Why: a closed <select> only paints its selected option, so until the
          // user reaches for the list one entry renders the same visible label.
          <option value={language}>{getCodeBlockLanguageLabel(language)}</option>
        )}
        {/* If the document has a language not in our list, show it as-is */}
        {languageListMounted && language && !isKnownCodeBlockLanguage(language) ? (
          <option key={language} value={language}>
            {language}
          </option>
        ) : null}
      </select>
      <button
        type="button"
        className="code-block-copy-btn"
        contentEditable={false}
        onClick={(event) => {
          event.stopPropagation()
          void copyText()
        }}
        aria-label={translate(
          'auto.components.editor.RichMarkdownCodeBlock.c72beafc0f',
          'Copy code'
        )}
        title={translate('auto.components.editor.RichMarkdownCodeBlock.c72beafc0f', 'Copy code')}
      >
        {copied ? (
          <>
            <Check size={14} />
            <span className="code-block-copy-label">
              {translate('auto.components.editor.RichMarkdownCodeBlock.232d9ed853', 'Copied')}
            </span>
          </>
        ) : (
          <Copy size={14} />
        )}
      </button>
      <NodeViewContent<'pre'> as="pre" />
      {/* Why: mermaid diagrams render as a live SVG preview below the editable
          source so users can see the result while editing. The code block stays
          editable — the diagram is read-only output. */}
      {isMermaid && node.textContent.trim() && (
        <div contentEditable={false} className="mermaid-preview">
          <MermaidBlock content={node.textContent.trim()} onExpand={expandMermaidDiagram} />
        </div>
      )}
    </NodeViewWrapper>
  )
}
