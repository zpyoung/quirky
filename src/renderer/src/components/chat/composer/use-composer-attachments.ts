import { useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { NativeChatComposerImageAttachment } from '../../native-chat/native-chat-composer-image-attachment'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/native-chat-composer-draft-store'
import { nativeChatAttachmentOwnerUnchanged } from '../../native-chat/native-chat-resolved-path-ownership'
import type { NativeChatAttachmentOwner } from '../../native-chat/native-chat-attachment-upload'
import { takeLongChatPaste } from './chat-long-paste'
import { CHAT_PASTED_TEXT_NAME } from '../../../../../shared/native-chat-file-attachments'
import { formatNativeChatFileReference } from '@/components/native-chat/native-chat-composer-target'
import type { NativeChatComposerInput } from '@/components/native-chat/native-chat-composer-input'
import { useNativeChatComposerAttachments } from '@/components/native-chat/use-native-chat-composer-attachments'
import { useNativeChatComposerPaste } from '@/components/native-chat/use-native-chat-composer-paste'
import { useNativeChatFileDrops } from '@/components/native-chat/use-native-chat-file-drops'
import {
  clipboardEventCopiedFilePaths,
  clipboardEventImageFile
} from '@/components/native-chat/native-chat-clipboard-payload'
import type { ComposerEditorHandle, ImeGesture } from './editor/types'
import type { ComposerMode, ComposerWorkspace } from './composer-types'

/** An image chip as the draft store and the pending-upload cache describe it. */
export type ComposerImage = NativeChatComposerImageAttachment

const NO_TAB = ''

/**
 * Wires the chat's paste, picker and drop hooks to the CodeMirror editor. The hooks speak to a
 * textarea-shaped input, so the editor is presented to them through one; image chips live in the
 * draft store under the scope key and come back as `images`. Without a `workspace` the composer
 * takes no attachments.
 */
export function useComposerAttachments(args: {
  scopeKey: string
  mode: ComposerMode
  workspace: ComposerWorkspace | undefined
  acceptsImages: boolean
  disabled: boolean
  ime: ImeGesture
  editor: RefObject<ComposerEditorHandle | null>
  replaceText: (next: string) => void
  setNotice: (notice: string | null) => void
}): {
  images: ComposerImage[]
  removeImage: (id: string) => void
  pickAttachments: () => void
  /** Takes images and copied files off a paste; false leaves the paste to the editor. */
  takePaste: (event: ClipboardEvent) => boolean
  flushPendingAttachments: () => void
  resolveAttachmentOwner: () => NativeChatAttachmentOwner
  reserveAttachment: (name: string, serverOwned?: boolean) => string | null
  dropAttachment: (id: string) => boolean
} {
  const {
    scopeKey,
    mode,
    workspace,
    acceptsImages,
    disabled,
    ime,
    editor,
    replaceText,
    setNotice
  } = args
  const attachable = workspace !== undefined && !disabled
  const disabledRef = useRef(!attachable)
  useLayoutEffect(() => {
    disabledRef.current = !attachable
  }, [attachable])

  const input = useMemo<NativeChatComposerInput>(
    () => ({
      get value() {
        return editor.current?.getValue() ?? ''
      },
      get selectionStart() {
        return editor.current?.selection().from ?? 0
      },
      get selectionEnd() {
        return editor.current?.selection().to ?? 0
      },
      get disabled() {
        return disabledRef.current
      },
      focus: () => editor.current?.focus(),
      select: () => {},
      setSelectionRange: () => {},
      contains: (node) => editor.current?.containsNode(node) ?? false,
      insertText: (text) => editor.current?.insertText(text),
      insertFileReferences: (paths) => {
        const current = editor.current
        if (!current) {
          return
        }
        if (mode !== 'chat') {
          for (const path of paths) {
            if (/\s/.test(path)) {
              current.insertText(`${formatNativeChatFileReference(path)} `)
            } else {
              current.insertPill({ kind: 'file', path })
            }
          }
          return
        }
        const { from, to } = current.selection()
        const draft = current.getValue()
        const before = draft.slice(0, from)
        const prefix = before && !/\s$/.test(before) ? ' ' : ''
        updateNativeChatComposerDraft(
          scopeKey,
          {
            text: `${before}${prefix}${paths.map(formatNativeChatFileReference).join(' ')} ${draft.slice(to)}`,
            document: undefined
          },
          'immediate'
        )
      }
    }),
    [editor, mode, scopeKey]
  )
  const inputRef = useRef<NativeChatComposerInput | null>(input)

  const noWorkspace = workspace === undefined
  const attachments = useNativeChatComposerAttachments({
    attachmentScopeKey: scopeKey,
    allowWithoutTarget: mode === 'chat',
    uploadFeedback: mode === 'chat',
    acceptsImages,
    caret: 0,
    disabled: !attachable,
    isComposing: ime.isComposing,
    resolveTarget: workspace?.resolveTarget ?? (() => null),
    textareaRef: inputRef,
    setCaret: () => {},
    setDraft: (updater) => replaceText(updater(editor.current?.getValue() ?? '')),
    setNotice
  })
  const { pickAttachments, attachExternalPaths, captureCopiedFiles, resolveAttachmentOwner } =
    useNativeChatFileDrops({
      paneKey: workspace?.paneKey ?? scopeKey,
      draftScopeKey: scopeKey,
      targetPtyId: workspace?.targetPtyId ?? null,
      terminalTabId: workspace?.terminalTabId ?? NO_TAB,
      ...(workspace?.worktreeId === undefined
        ? {}
        : { structuredWorktreeId: workspace.worktreeId }),
      ...(workspace?.structuredSession === undefined
        ? {}
        : { structuredSession: workspace.structuredSession }),
      disabled: !attachable,
      attachResolvedPaths: attachments.attachResolvedPaths,
      pendingChips: attachments.pendingChips,
      setNotice
    })
  const { beginPendingImageAttachment, dropPendingImageAttachment } = attachments
  const takeLongPaste = useCallback(
    (text: string) => {
      if (mode !== 'chat' || !editor.current || disabledRef.current || ime.isComposing()) {
        return false
      }
      const owner = resolveAttachmentOwner()
      return takeLongChatPaste({
        text,
        editor: editor.current,
        scopeKey,
        imagePaths: readNativeChatComposerDraft(scopeKey).images.map((image) => image.path),
        owner,
        ownerCurrent: () => nativeChatAttachmentOwnerUnchanged(owner, resolveAttachmentOwner()),
        reserve: () =>
          beginPendingImageAttachment(
            undefined,
            CHAT_PASTED_TEXT_NAME,
            owner.kind === 'runtime-session'
          ),
        drop: dropPendingImageAttachment,
        notice: setNotice
      })
    },
    [
      beginPendingImageAttachment,
      dropPendingImageAttachment,
      editor,
      ime,
      mode,
      scopeKey,
      resolveAttachmentOwner,
      setNotice
    ]
  )
  const { handlePaste } = useNativeChatComposerPaste({
    targetKey: JSON.stringify([scopeKey, workspace?.paneKey, workspace?.targetPtyId]),
    attachmentScopeKey: scopeKey,
    ...(workspace === undefined ? {} : { agent: workspace.agent }),
    disabled: !attachable,
    caret: 0,
    resolveAttachmentOwner,
    attachResolvedPaths: attachments.attachResolvedPaths,
    attachCopiedFiles: attachExternalPaths,
    captureCopiedFiles,
    beginPendingImageAttachment: attachments.beginPendingImageAttachment,
    resolvePendingImageAttachment: attachments.pendingChips.resolve,
    revealPendingImageAttachment: attachments.revealPendingImageAttachment,
    dropPendingImageAttachment: attachments.dropPendingImageAttachment,
    insertTypedText: (text) => {
      if (disabledRef.current || !editor.current) {
        return false
      }
      if (takeLongPaste(text)) {
        return true
      }
      editor.current.focus()
      editor.current.insertText(text)
      return true
    },
    setCaret: () => {},
    setNotice
  })

  const takePaste = useCallback(
    (event: ClipboardEvent): boolean => {
      if (noWorkspace) {
        return false
      }
      if (clipboardEventCopiedFilePaths(event).length === 0 && !clipboardEventImageFile(event)) {
        if (
          !event.defaultPrevented &&
          takeLongPaste(event.clipboardData?.getData('text/plain') ?? '')
        ) {
          event.preventDefault()
          return true
        }
        return false
      }
      handlePaste(event)
      return true
    },
    [handlePaste, noWorkspace, takeLongPaste]
  )

  return {
    images: attachments.imageAttachments,
    removeImage: attachments.removeImageAttachment,
    pickAttachments,
    resolveAttachmentOwner,
    reserveAttachment: (name, serverOwned) =>
      attachments.beginPendingImageAttachment(undefined, name, serverOwned),
    dropAttachment: attachments.dropPendingImageAttachment,
    takePaste,
    flushPendingAttachments: attachments.flushPendingAttachments
  }
}
