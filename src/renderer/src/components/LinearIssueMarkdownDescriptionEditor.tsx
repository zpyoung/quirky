import React, { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import Placeholder from '@tiptap/extension-placeholder'
import { LoaderCircle } from 'lucide-react'

import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown-extensions'
import { setRichMarkdownImageResolverContext } from '@/components/editor/rich-markdown-image-context'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/raw-markdown-html'
import { serializeRichMarkdownForReconcile } from '@/components/editor/rich-markdown-reconcile-serializer'
import { commitRichMarkdownSerialization } from '@/components/editor/rich-markdown-serialization-commit'
import {
  createRichMarkdownEditorCodec,
  type RichMarkdownEditorCodec
} from '@/components/editor/rich-markdown-source-transport'
import { LinearIssueMarkdownToolbar } from '@/components/LinearIssueMarkdownToolbar'
import { RichMarkdownTableControls } from '@/components/editor/RichMarkdownTableControls'
import { isScreenSubmitShortcut } from '@/lib/screen-submit-shortcut'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  getRichMarkdownSpellcheckAttribute,
  useRichMarkdownSpellcheckAttribute
} from '@/components/editor/rich-markdown-spellcheck'

type LinearIssueMarkdownDescriptionEditorProps = {
  value: string
  imageUrls?: Record<string, string>
  onChange: (value: string) => void
  onSave: (value: string) => void
  density: 'page' | 'drawer'
  disabled: boolean
  submitShortcutLabel: string
}

function createLinearIssueMarkdownExtensions(codec: RichMarkdownEditorCodec) {
  const extensions = createRichMarkdownExtensions({ codec })
  return [
    ...extensions,
    Placeholder.configure({
      placeholder: translate(
        'auto.components.LinearIssueMarkdownDescriptionEditor.4f2fddc2b7',
        'No description provided.'
      )
    })
  ]
}

function serializeLikeDescriptionEditor(markdown: string): string | null {
  return serializeRichMarkdownForReconcile(markdown, { normalizeLoadedDocument: null })
}

export function LinearIssueMarkdownDescriptionEditor({
  value,
  imageUrls,
  onChange,
  onSave,
  density,
  disabled,
  submitShortcutLabel
}: LinearIssueMarkdownDescriptionEditorProps): React.JSX.Element {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const lastEditorMarkdownRef = useRef(value)
  const originalSourceRef = useRef(value)
  const baseCanonicalRef = useRef(value)
  const editorScrollRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const richMarkdownSpellcheckEnabled = useAppStore(
    (s) => s.settings?.richMarkdownSpellcheckEnabled ?? true
  )
  // Why: changing language recreates Tiptap and re-registers tokenizers, so it
  // must also receive a fresh private Marked registry instead of growing one.
  const codec = useMemo(() => {
    void language
    return createRichMarkdownEditorCodec()
  }, [language])
  const linearIssueMarkdownExtensions = useMemo(() => {
    // Why: Tiptap freezes extension options when the editor is created; the
    // language value is the recreation key for translated extension options.
    void language
    return createLinearIssueMarkdownExtensions(codec)
  }, [codec, language])

  // Why: the editor rewrites Markdown in its own style, so text it loaded must be reported as it was stored.
  const toStoredMarkdown = (source: Editor): string => {
    const markdown = source.getMarkdown()
    return markdown.trimEnd() === baseCanonicalRef.current.trimEnd()
      ? originalSourceRef.current
      : markdown
  }

  // Why: the round-trip proof is too slow for every keystroke, so edits are carried into the stored text on save.
  const commitStoredMarkdown = (source: Editor): string => {
    const stored = toStoredMarkdown(source)
    if (stored === originalSourceRef.current) {
      return stored
    }
    return commitRichMarkdownSerialization(
      source,
      { originalSourceRef, baseCanonicalRef, lastCommittedMarkdownRef: lastEditorMarkdownRef },
      serializeLikeDescriptionEditor
    ).markdown
  }

  const editor = useEditor(
    {
      immediatelyRender: false,
      extensions: linearIssueMarkdownExtensions,
      content: encodeRawMarkdownHtmlForRichEditor(value, codec),
      contentType: 'markdown',
      editable: !disabled,
      editorProps: {
        attributes: {
          class: 'rich-markdown-editor',
          spellcheck: getRichMarkdownSpellcheckAttribute(richMarkdownSpellcheckEnabled),
          'aria-label': 'Issue description'
        },
        handleKeyDown: (_view, event) => {
          if (!isScreenSubmitShortcut(event)) {
            return false
          }
          event.preventDefault()
          editorRef.current?.commands.blur()
          return true
        }
      },
      onFocus: () => {
        window.api.ui.setMarkdownEditorFocused(true)
      },
      onBlur: ({ editor: nextEditor }) => {
        window.api.ui.setMarkdownEditorFocused(false)
        const nextValue = commitStoredMarkdown(nextEditor)
        lastEditorMarkdownRef.current = nextValue
        onChange(nextValue)
        onSave(nextValue)
      },
      onUpdate: ({ editor: nextEditor }) => {
        const nextValue = toStoredMarkdown(nextEditor)
        lastEditorMarkdownRef.current = nextValue
        onChange(nextValue)
      }
    },
    [codec, language]
  )
  useRichMarkdownSpellcheckAttribute(editor, richMarkdownSpellcheckEnabled)

  useEffect(() => {
    if (editor) {
      setRichMarkdownImageResolverContext(editor, { filePath: '', imageUrls })
    }
  }, [editor, imageUrls])

  useEffect(() => {
    editorRef.current = editor
    if (editor) {
      originalSourceRef.current = lastEditorMarkdownRef.current
      baseCanonicalRef.current = editor.getMarkdown()
    }
  }, [editor])

  useEffect(() => {
    editor?.setEditable(!disabled)
  }, [disabled, editor])

  useEffect(() => {
    if (!editor || value === lastEditorMarkdownRef.current) {
      return
    }

    const currentMarkdown = editor.getMarkdown()
    if (currentMarkdown === value) {
      lastEditorMarkdownRef.current = value
      originalSourceRef.current = value
      baseCanonicalRef.current = value
      return
    }

    // Why: Linear remains the source of truth when the selected issue changes
    // or an optimistic save is reverted; keep the rich view aligned with it.
    // It is not the user's edit, so undo must not bring back (and then save) the text it replaced.
    editor
      .chain()
      .setMeta('addToHistory', false)
      .setContent(encodeRawMarkdownHtmlForRichEditor(value, codec), {
        contentType: 'markdown',
        emitUpdate: false
      })
      .run()
    lastEditorMarkdownRef.current = value
    originalSourceRef.current = value
    baseCanonicalRef.current = editor.getMarkdown()
  }, [codec, editor, value])

  return (
    <div
      className={cn(
        'linear-issue-markdown-editor',
        density === 'page'
          ? 'linear-issue-markdown-editor-page'
          : 'linear-issue-markdown-editor-drawer',
        disabled && 'is-disabled'
      )}
    >
      <LinearIssueMarkdownToolbar editor={editor} disabled={disabled} />
      <div ref={editorScrollRef} className="linear-issue-markdown-scroll relative scrollbar-sleek">
        <EditorContent editor={editor} />
        <RichMarkdownTableControls
          disabled={disabled}
          editor={editor}
          scrollContainerRef={editorScrollRef}
        />
      </div>
      <div className="linear-issue-markdown-save-hint pointer-events-none absolute bottom-1.5 right-2 z-10 flex items-center gap-1.5 text-[10px] text-muted-foreground/75">
        <span className="flex items-center gap-1">
          <span>{submitShortcutLabel}</span>
          <span>
            {translate('auto.components.LinearIssueMarkdownDescriptionEditor.a7301a11f3', 'save')}
          </span>
        </span>
        <span className="text-muted-foreground/35">·</span>
        <span>
          {translate('auto.components.LinearIssueMarkdownDescriptionEditor.d9c47069ef', 'Markdown')}
        </span>
      </div>
      {disabled ? (
        <LoaderCircle className="absolute right-2 top-2 size-4 animate-spin text-muted-foreground" />
      ) : null}
    </div>
  )
}
