import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useEditor, type Editor } from '@tiptap/react'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import {
  createRichMarkdownEditorConfig,
  type EditorConfigParams
} from './rich-markdown-editor-config'

export function useRichMarkdownEditorInstance(params: EditorConfigParams): Editor | null {
  const options = useShallow((value: EditorConfigParams) => value)(params)
  const extensions = useMemo(
    () =>
      createRichMarkdownExtensions({
        codec: options.codec,
        includePlaceholder: true,
        htmlSuperscriptLinks: true,
        htmlSuperscriptLinkContext: options.htmlSuperscriptLinkContext
      }),
    [options.codec, options.htmlSuperscriptLinkContext]
  )
  const editor = useEditor(
    useMemo(
      () => ({
        extensions,
        ...createRichMarkdownEditorConfig(options)
      }),
      [extensions, options]
    ),
    // Keep the editor instance stable while its options change. Tiptap updates
    // the live editor options when this list is empty, preserving selection and
    // history instead of reparsing the initial content.
    []
  )
  params.editorRef.current = editor ?? null
  return editor
}
