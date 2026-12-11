import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import Placeholder from '@tiptap/extension-placeholder'
import { ImageIcon, Paperclip } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { isScreenSubmitShortcut } from '@/lib/screen-submit-shortcut'
import { createRichMarkdownExtensions } from '@/components/editor/rich-markdown-extensions'
import { RichMarkdownToolbar } from '@/components/editor/RichMarkdownToolbar'
import {
  getLinkBubblePosition,
  RichMarkdownLinkBubble,
  type LinkBubbleState
} from '@/components/editor/RichMarkdownLinkBubble'
import { encodeRawMarkdownHtmlForRichEditor } from '@/components/editor/raw-markdown-html'
import { createRichMarkdownEditorCodec } from '@/components/editor/rich-markdown-source-transport'
import {
  createEditableMarkdownLinkBubble,
  getRichMarkdownSelectionLinkBubble
} from '@/components/editor/rich-markdown-selected-link-actions'
import { useLinkBubble } from '@/components/editor/useLinkBubble'
import { normalizeSoftBreaks } from '@/components/editor/rich-markdown-normalize'
import { GitHubMarkdownComposerPreviewPane } from '@/components/github/github-markdown-composer-preview-pane'
import { GitHubMarkdownComposerEditorPane } from '@/components/github/GitHubMarkdownComposerEditorPane'
import {
  GitHubMarkdownComposerTabbar,
  type ComposerTab
} from '@/components/github/github-markdown-composer-tabbar'
import { hasBoundedGitHubMarkdownImageUrlText } from '@/components/github/github-markdown-image-url'
import { useImageInput } from '@/components/github/use-image-input'
import type { GitHubOwnerRepo } from '../../../../shared/github/pull-request-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  getRichMarkdownSpellcheckAttribute,
  useRichMarkdownSpellcheckAttribute
} from '@/components/editor/rich-markdown-spellcheck'
import { createGitHubComposerLinkEventHandlers } from './github-markdown-composer-link-events'
import { toast } from 'sonner'
import { readGitHubDraftImageFile } from './github-draft-image-file'

type GitHubMarkdownComposerProps = {
  value: string
  onChange: (value: string) => void
  placeholder: string
  minHeightClassName?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  onSubmitShortcut?: () => void
  layout?: 'stacked' | 'tabbed'
  previewGithubRepo?: GitHubOwnerRepo | null
  allowDraftImages?: boolean
  editorAriaLabel?: string
  onDraftImagePendingChange?: (pending: boolean) => void
}

export function GitHubMarkdownComposer({
  value,
  onChange,
  placeholder,
  minHeightClassName = 'min-h-32',
  className,
  disabled = false,
  autoFocus = false,
  onSubmitShortcut,
  layout = 'stacked',
  previewGithubRepo = null,
  allowDraftImages = false,
  editorAriaLabel,
  onDraftImagePendingChange
}: GitHubMarkdownComposerProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<Editor | null>(null)
  const draftImageInputRef = useRef<HTMLInputElement | null>(null)
  const draftImagePendingRef = useRef(false)
  const applyingExternalValueRef = useRef(false)
  const lastSyncedMarkdownRef = useRef(value)
  const onChangeRef = useRef(onChange)
  const onSubmitShortcutRef = useRef(onSubmitShortcut)
  const disabledRef = useRef(disabled)
  const isEditingLinkRef = useRef(false)
  const richMarkdownSpellcheckEnabled = useAppStore(
    (s) => s.settings?.richMarkdownSpellcheckEnabled ?? true
  )
  const [activeTab, setActiveTab] = useState<ComposerTab>('write')
  const [linkBubble, setLinkBubble] = useState<LinkBubbleState | null>(null)
  const [isEditingLink, setIsEditingLink] = useState(false)
  const isTabbed = layout === 'tabbed'
  const codec = useMemo(() => createRichMarkdownEditorCodec(), [])

  const {
    imageUrl,
    imageInputOpen,
    imageInputRef,
    openImagePicker,
    setImageUrl,
    setImageInputOpen,
    insertImageUrl
  } = useImageInput(editorRef, disabledRef, () => setActiveTab('write'))

  useLayoutEffect(() => {
    onChangeRef.current = onChange
    onSubmitShortcutRef.current = onSubmitShortcut
    disabledRef.current = disabled
    isEditingLinkRef.current = isEditingLink
  }, [disabled, isEditingLink, onChange, onSubmitShortcut])

  const extensions = useMemo(
    () => [
      ...createRichMarkdownExtensions({ codec }),
      Placeholder.configure({
        includeChildren: true,
        placeholder
      })
    ],
    [codec, placeholder]
  )

  const cancelHoverBubbleRef = useRef<() => void>(() => {})
  const closeLinkBubble = useCallback(() => {
    cancelHoverBubbleRef.current()
    setIsEditingLink(false)
    setLinkBubble(null)
  }, [])
  const openLinkEditor = useCallback(() => {
    const currentEditor = editorRef.current
    if (!currentEditor || disabledRef.current) {
      return
    }
    const selectionBubble = getRichMarkdownSelectionLinkBubble(currentEditor, rootRef.current)
    if (selectionBubble && selectionBubble.kind === 'markdown') {
      cancelHoverBubbleRef.current()
      setLinkBubble(selectionBubble)
      setIsEditingLink(true)
      return
    }
    const position = getLinkBubblePosition(currentEditor, rootRef.current)
    if (!position) {
      currentEditor.commands.focus()
      return
    }
    cancelHoverBubbleRef.current()
    setLinkBubble(createEditableMarkdownLinkBubble('', position))
    setIsEditingLink(true)
  }, [])

  const [linkEvents] = useState(() => createGitHubComposerLinkEventHandlers(closeLinkBubble))

  const attachDraftImage = useCallback(
    (file: File) => {
      const current = editorRef.current
      if (!current || current.isDestroyed || disabledRef.current || draftImagePendingRef.current) {
        return
      }
      draftImagePendingRef.current = true
      onDraftImagePendingChange?.(true)
      void readGitHubDraftImageFile(file, current.getMarkdown())
        .then((src) => {
          if (editorRef.current === current && !current.isDestroyed && !disabledRef.current) {
            current.chain().focus().setImage({ src, alt: 'Pasted image' }).run()
          }
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : 'Could not attach image.')
        })
        .finally(() => {
          draftImagePendingRef.current = false
          onDraftImagePendingChange?.(false)
        })
    },
    [onDraftImagePendingChange]
  )

  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    editable: !disabled,
    content: encodeRawMarkdownHtmlForRichEditor(value, codec),
    contentType: 'markdown',
    editorProps: {
      handlePaste: (_view, event) => {
        const image =
          allowDraftImages &&
          Array.from(event.clipboardData?.files ?? []).find((file) =>
            file.type.startsWith('image/')
          )
        if (!image) {
          return false
        }
        event.preventDefault()
        attachDraftImage(image)
        return true
      },
      handleDrop: (_view, event) => {
        const image =
          allowDraftImages &&
          Array.from(event.dataTransfer?.files ?? []).find((file) => file.type.startsWith('image/'))
        if (!image) {
          return false
        }
        event.preventDefault()
        attachDraftImage(image)
        return true
      },
      handleDOMEvents: linkEvents.domEvents,
      handleClick: linkEvents.handleProseMirrorClick,
      attributes: {
        class: cn('rich-markdown-editor github-markdown-composer-editor', minHeightClassName),
        ...(editorAriaLabel
          ? { role: 'textbox', 'aria-label': editorAriaLabel, 'aria-multiline': 'true' }
          : {}),
        spellcheck: getRichMarkdownSpellcheckAttribute(richMarkdownSpellcheckEnabled)
      },
      handleKeyDown: (_view, event) => {
        if (isScreenSubmitShortcut(event)) {
          const submit = onSubmitShortcutRef.current
          if (submit) {
            event.preventDefault()
            event.stopPropagation()
            submit()
            return true
          }
        }
        const isMac = navigator.userAgent.includes('Mac')
        const mod = isMac ? event.metaKey : event.ctrlKey
        if (mod && event.key.toLowerCase() === 'k') {
          event.preventDefault()
          event.stopPropagation()
          openLinkEditor()
          return true
        }
        if (event.key === 'Escape' && imageInputOpen) {
          event.preventDefault()
          event.stopPropagation()
          setImageInputOpen(false)
          return true
        }
        return false
      }
    },
    onCreate: ({ editor: nextEditor }) => {
      editorRef.current = nextEditor
      normalizeSoftBreaks(nextEditor)
      lastSyncedMarkdownRef.current = value
      if (autoFocus) {
        requestAnimationFrame(() => nextEditor.commands.focus('end'))
      }
    },
    onDestroy: () => {
      editorRef.current = null
    },
    onUpdate: ({ editor: nextEditor }) => {
      if (applyingExternalValueRef.current) {
        return
      }
      const markdown = nextEditor.getMarkdown()
      lastSyncedMarkdownRef.current = markdown
      onChangeRef.current(markdown)
    },
    onSelectionUpdate: () => {
      if (isEditingLinkRef.current) {
        setIsEditingLink(false)
        setLinkBubble(null)
      }
    }
  })
  const {
    handleLinkSave,
    handleLinkRemove,
    handleLinkEditCancel,
    handleLinkCopy,
    cancelHoverBubble,
    onBubblePointerEnter,
    onBubblePointerLeave
  } = useLinkBubble(editor, rootRef, linkBubble, isEditingLink, setLinkBubble, setIsEditingLink)
  useEffect(() => {
    cancelHoverBubbleRef.current = cancelHoverBubble
  }, [cancelHoverBubble])
  useRichMarkdownSpellcheckAttribute(editor, richMarkdownSpellcheckEnabled)

  useEffect(() => {
    if (!editor) {
      return
    }
    editorRef.current = editor
    editor.setEditable(!disabled)
  }, [disabled, editor])

  useEffect(() => {
    if (!editor) {
      return
    }
    // Why: parent clears to '' after submit; always reset the editor so stale
    // draft text never survives a successful comment post.
    if (!value.trim()) {
      if (editor.getMarkdown().trim()) {
        applyingExternalValueRef.current = true
        try {
          editor.commands.clearContent(true)
          normalizeSoftBreaks(editor)
          lastSyncedMarkdownRef.current = ''
        } finally {
          applyingExternalValueRef.current = false
        }
      } else {
        lastSyncedMarkdownRef.current = ''
      }
      return
    }
    if (value === lastSyncedMarkdownRef.current || value === editor.getMarkdown()) {
      lastSyncedMarkdownRef.current = value
      return
    }
    applyingExternalValueRef.current = true
    try {
      editor.commands.setContent(encodeRawMarkdownHtmlForRichEditor(value, codec), {
        contentType: 'markdown',
        emitUpdate: false
      })
      normalizeSoftBreaks(editor)
      lastSyncedMarkdownRef.current = value
    } finally {
      applyingExternalValueRef.current = false
    }
  }, [codec, editor, value])

  const toolbar = (
    <RichMarkdownToolbar
      editor={editor}
      onToggleLink={openLinkEditor}
      onImagePick={openImagePicker}
    />
  )

  const imageInputRow = imageInputOpen ? (
    <form
      className="github-markdown-composer-image-row"
      onSubmit={(event) => {
        event.preventDefault()
        insertImageUrl()
      }}
    >
      <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <Input
        ref={imageInputRef}
        value={imageUrl}
        onChange={(event) => setImageUrl(event.target.value)}
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            event.stopPropagation()
            insertImageUrl()
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setImageInputOpen(false)
          }
        }}
        placeholder={translate(
          'auto.components.github.GitHubMarkdownComposer.f24783f470',
          'https://...'
        )}
        disabled={disabled}
        className="h-8 min-w-0 text-xs"
      />
      <Button
        type="submit"
        size="xs"
        disabled={disabled || !hasBoundedGitHubMarkdownImageUrlText(imageUrl)}
      >
        {translate('auto.components.github.GitHubMarkdownComposer.e3bd59143c', 'Insert')}
      </Button>
      <Button type="button" variant="ghost" size="xs" onClick={() => setImageInputOpen(false)}>
        {translate('auto.components.github.GitHubMarkdownComposer.015b4e607d', 'Cancel')}
      </Button>
    </form>
  ) : null
  const editorPane = <GitHubMarkdownComposerEditorPane disabled={disabled} editor={editor} />
  const previewPane = (
    <GitHubMarkdownComposerPreviewPane
      value={value}
      minHeightClassName={minHeightClassName}
      previewGithubRepo={previewGithubRepo}
    />
  )
  const attachmentFooter =
    isTabbed || allowDraftImages ? (
      <button
        type="button"
        className="github-markdown-composer-attachment"
        disabled={disabled}
        onClick={allowDraftImages ? () => draftImageInputRef.current?.click() : openImagePicker}
      >
        <Paperclip className="size-3.5 shrink-0" />
        <span>
          {translate(
            'auto.components.github.GitHubMarkdownComposer.b7e4a1c902',
            'Paste, drop, or click to add files'
          )}
        </span>
      </button>
    ) : null
  return (
    <div
      ref={rootRef}
      className={cn(
        'github-markdown-composer relative overflow-hidden rounded-md border border-input bg-background shadow-xs',
        isTabbed && 'github-markdown-composer-tabbed',
        disabled && 'opacity-60',
        className
      )}
    >
      {isTabbed ? (
        <GitHubMarkdownComposerTabbar activeTab={activeTab} onTabChange={setActiveTab}>
          {toolbar}
        </GitHubMarkdownComposerTabbar>
      ) : (
        toolbar
      )}
      {imageInputRow}
      {isTabbed ? (activeTab === 'write' ? editorPane : previewPane) : editorPane}
      {allowDraftImages ? (
        <input
          type="file"
          hidden
          ref={draftImageInputRef}
          accept="image/png,image/jpeg,image/gif"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            if (file) {
              attachDraftImage(file)
            }
            event.currentTarget.value = ''
          }}
        />
      ) : null}
      {attachmentFooter}
      {linkBubble ? (
        <RichMarkdownLinkBubble
          anchorElement={rootRef.current}
          linkBubble={linkBubble}
          isEditing={isEditingLink}
          readOnly={disabled}
          onDismiss={() => {
            cancelHoverBubble()
            setLinkBubble(null)
            setIsEditingLink(false)
          }}
          onSave={handleLinkSave}
          onRemove={handleLinkRemove}
          onEditStart={() => {
            cancelHoverBubble()
            setIsEditingLink(true)
          }}
          onEditCancel={handleLinkEditCancel}
          onCopy={handleLinkCopy}
          onPointerEnter={onBubblePointerEnter}
          onPointerLeave={onBubblePointerLeave}
          portalToDocument
        />
      ) : null}
    </div>
  )
}
