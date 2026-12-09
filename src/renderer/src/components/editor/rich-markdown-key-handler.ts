import { isImeOwnedKeyboardEvent } from '@/lib/ime-composition-keyboard-event'
import type { MutableRefObject, Dispatch, SetStateAction } from 'react'
import type { Editor } from '@tiptap/react'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { useAppStore } from '@/store'
import { isMarkdownPreviewFindShortcut } from './markdown-preview-search'
import { handleRichMarkdownAddReviewNoteShortcut } from './rich-markdown-annotation-shortcut'
import type { LinkBubbleState } from './RichMarkdownLinkBubble'
import { commitRow, type DocLinkMenuRow, type DocLinkMenuState } from './rich-markdown-commands'
import {
  runSlashCommand,
  type SlashCommand,
  type SlashMenuState
} from './rich-markdown-slash-commands'
import {
  collapseEmptyListContinuationParagraph,
  commitEmptyOrderedListMarkerAsText,
  convertEmptyNestedOrderedItemToContinuation,
  exitTrailingEmptyOrderedListItem
} from './rich-markdown-list-continuation'
import { deleteAdjacentEmptyParagraph } from './rich-markdown-empty-paragraph-delete'
import { handleRichMarkdownTableBackspace } from './rich-markdown-table-row-delete'
import { handleRichMarkdownTableEnter } from './rich-markdown-table-enter'
import { handleRichMarkdownTableTab } from './rich-markdown-table-tab'
import {
  indentRichMarkdownListItem,
  outdentRichMarkdownListItem
} from './rich-markdown-list-indent'
import {
  indentRichMarkdownCodeBlock,
  outdentRichMarkdownCodeBlock
} from './rich-markdown-code-block-indent'
import { handleRichMarkdownCitationKey } from './rich-markdown-citation-keyboard'
import type { RichMarkdownHtmlSuperscriptLinkContext } from './rich-markdown-html-superscript-link-context'
import { getRichMarkdownSelectionLinkBubble } from './rich-markdown-selected-link-actions'
import { handleRichMarkdownLinkShortcut } from './rich-markdown-link-shortcut'
import { handleRichMarkdownSaveShortcut } from './rich-markdown-save-shortcut'
import { flushPendingProseMirrorSelection } from './rich-markdown-selection-flush'

export type KeyHandlerContext = {
  isMac: boolean
  editorRef: MutableRefObject<Editor | null>
  rootRef: MutableRefObject<HTMLDivElement | null>
  lastCommittedMarkdownRef: MutableRefObject<string>
  originalSourceRef: MutableRefObject<string>
  baseCanonicalRef: MutableRefObject<string>
  reconcileRoundTripRef: MutableRefObject<(markdown: string) => string | null>
  onContentChangeRef: MutableRefObject<(content: string) => void>
  onSaveRef: MutableRefObject<(content: string) => void>
  isEditingLinkRef: MutableRefObject<boolean>
  slashMenuRef: MutableRefObject<SlashMenuState | null>
  filteredSlashCommandsRef: MutableRefObject<SlashCommand[]>
  selectedCommandIndexRef: MutableRefObject<number>
  docLinkMenuRef: MutableRefObject<DocLinkMenuState | null>
  filteredDocLinkRowsRef: MutableRefObject<DocLinkMenuRow[]>
  selectedDocLinkIndexRef: MutableRefObject<number>
  handleLocalImagePickRef: MutableRefObject<() => void>
  handleEmojiPickRef: MutableRefObject<(menu: SlashMenuState) => void>
  typedEmptyOrderedListMarkerRef: MutableRefObject<boolean>
  /** Returns true when the pending edit was rejected instead of committed. */
  flushPendingSerialization: () => boolean
  openSearchRef: MutableRefObject<() => void>
  openAnnotationPopoverRef: MutableRefObject<(requireLiveSelection?: boolean) => boolean>
  setIsEditingLink: (editing: boolean) => void
  setLinkBubble: (bubble: LinkBubbleState | null) => void
  setSelectedCommandIndex: Dispatch<SetStateAction<number>>
  setSelectedDocLinkIndex: Dispatch<SetStateAction<number>>
  setSlashMenu: Dispatch<SetStateAction<SlashMenuState | null>>
  setDocLinkMenu: (menu: DocLinkMenuState | null) => void
  openSelectedHtmlSuperscriptLink?: () => boolean
  linkBubbleOwnerId: string
  htmlSuperscriptLinkContext: RichMarkdownHtmlSuperscriptLinkContext
}

function isComposingMarkdownInput(event: KeyboardEvent, editor: Editor | null): boolean {
  return isImeOwnedKeyboardEvent(event) || editor?.view.composing === true
}

/**
 * Why: extracted from RichMarkdownEditor to stay under the file line-limit
 * while keeping the keyboard handler logic co-located and testable.
 */
export function createRichMarkdownKeyHandler(
  ctx: KeyHandlerContext
): (_view: unknown, event: KeyboardEvent) => boolean {
  return (_view, event) => {
    if (isImeOwnedKeyboardEvent(event)) {
      return false
    }
    // Save must flush pending text even while the editor's composition state lingers.
    if (handleRichMarkdownSaveShortcut(ctx, event)) {
      return true
    }
    if (isComposingMarkdownInput(event, ctx.editorRef.current)) {
      return false
    }
    const mod = ctx.isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
    if (
      handleRichMarkdownCitationKey({
        editor: ctx.editorRef.current,
        event,
        linkBubbleOwnerId: ctx.linkBubbleOwnerId,
        onOpen: ctx.openSelectedHtmlSuperscriptLink,
        onOpenBubble: () => {
          const ed = ctx.editorRef.current
          if (!ed) {
            return false
          }
          const bubble = getRichMarkdownSelectionLinkBubble(ed, ctx.rootRef.current)
          if (!bubble) {
            return false
          }
          ctx.setIsEditingLink(false)
          ctx.setLinkBubble(bubble)
          return true
        }
      })
    ) {
      return true
    }
    if (
      isMarkdownPreviewFindShortcut(
        event,
        getShortcutPlatform(),
        useAppStore.getState().keybindings
      )
    ) {
      event.preventDefault()
      ctx.openSearchRef.current()
      return true
    }
    if (handleRichMarkdownAddReviewNoteShortcut(ctx, event)) {
      return true
    }

    // Strikethrough: Cmd/Ctrl+Shift+X (standard shortcut used by Google
    // Docs, Notion, etc. — supplements Tiptap's built-in Mod+Shift+S).
    if (mod && event.shiftKey && event.key.toLowerCase() === 'x') {
      event.preventDefault()
      ctx.editorRef.current?.chain().focus().toggleStrike().run()
      return true
    }

    if (
      handleRichMarkdownLinkShortcut({
        editor: ctx.editorRef.current,
        event,
        isEditing: ctx.isEditingLinkRef.current,
        isMac: ctx.isMac,
        root: ctx.rootRef.current,
        setEditing: ctx.setIsEditingLink,
        setLinkBubble: ctx.setLinkBubble
      })
    ) {
      return true
    }

    if (event.key === 'Backspace') {
      const ed = ctx.editorRef.current
      if (
        ed &&
        !isComposingMarkdownInput(event, ed) &&
        (convertEmptyNestedOrderedItemToContinuation(ed) ||
          collapseEmptyListContinuationParagraph(ed) ||
          deleteAdjacentEmptyParagraph(ed, 'backward') ||
          handleRichMarkdownTableBackspace(ed))
      ) {
        event.preventDefault()
        return true
      }
    }

    if (event.key === 'Delete') {
      const ed = ctx.editorRef.current
      if (
        ed &&
        !isComposingMarkdownInput(event, ed) &&
        deleteAdjacentEmptyParagraph(ed, 'forward')
      ) {
        event.preventDefault()
        return true
      }
    }

    // Only a slash menu with matches owns Enter/Tab; an empty one ("No blocks found") passes them to table handling.
    const slashMenuOwnsKeys =
      ctx.slashMenuRef.current !== null && ctx.filteredSlashCommandsRef.current.length > 0

    if (event.key === 'Enter') {
      const ed = ctx.editorRef.current
      if (
        ed &&
        !isComposingMarkdownInput(event, ed) &&
        ctx.typedEmptyOrderedListMarkerRef.current &&
        commitEmptyOrderedListMarkerAsText(ed)
      ) {
        ctx.typedEmptyOrderedListMarkerRef.current = false
        event.preventDefault()
        return true
      }
      if (ed && !isComposingMarkdownInput(event, ed) && exitTrailingEmptyOrderedListItem(ed)) {
        event.preventDefault()
        return true
      }
      // Table Enter must precede unserializable in-cell paragraph insertion; the doc-link menu and a non-empty slash menu keep Enter.
      if (
        ed &&
        !slashMenuOwnsKeys &&
        !ctx.docLinkMenuRef.current &&
        !isComposingMarkdownInput(event, ed) &&
        handleRichMarkdownTableEnter(ed, event, mod)
      ) {
        event.preventDefault()
        return true
      }
    }

    // The doc-link menu and a non-empty slash menu own Tab; otherwise navigate table cells before list/code indentation and prevent focus escape.
    if (event.key === 'Tab' && !slashMenuOwnsKeys && !ctx.docLinkMenuRef.current) {
      event.preventDefault()
      const ed = ctx.editorRef.current
      if (!ed) {
        return true
      }
      flushPendingProseMirrorSelection(ed)

      // Why: Quirky's Tab handler runs before TipTap Table shortcuts and used to
      // always sink/lift lists, so table cell Tab/Shift-Tab never fired.
      if (!isComposingMarkdownInput(event, ed) && handleRichMarkdownTableTab(ed, event.shiftKey)) {
        return true
      }

      if (event.shiftKey) {
        if (!outdentRichMarkdownCodeBlock(ed)) {
          outdentRichMarkdownListItem(ed)
        }
        return true
      }

      if (ed.isActive('codeBlock')) {
        indentRichMarkdownCodeBlock(ed)
        return true
      }

      // Why: sinkListItem succeeds when the item has a previous sibling;
      // otherwise it no-ops. Either way we consume Tab to prevent focus escape.
      indentRichMarkdownListItem(ed)
      return true
    }

    // ── Doc-link menu navigation ──────────────────────
    // Why: this block MUST be registered before the slash-menu block below.
    // The slash-menu block early-returns with `return false` when no slash
    // menu is open, which short-circuits every subsequent handler — a
    // doc-link block placed after it would be dead code. When THIS menu is
    // closed, fall through (no early return) so the slash-menu block below
    // still gets a chance.
    const currentDocLinkMenu = ctx.docLinkMenuRef.current
    if (currentDocLinkMenu) {
      const currentFilteredDocLinkRows = ctx.filteredDocLinkRowsRef.current
      const activeEditorForDocLink = ctx.editorRef.current

      if (event.key === 'ArrowDown') {
        if (currentFilteredDocLinkRows.length === 0) {
          return false
        }
        event.preventDefault()
        ctx.setSelectedDocLinkIndex(
          (currentIndex) => (currentIndex + 1) % currentFilteredDocLinkRows.length
        )
        return true
      }
      if (event.key === 'ArrowUp') {
        if (currentFilteredDocLinkRows.length === 0) {
          return false
        }
        event.preventDefault()
        ctx.setSelectedDocLinkIndex(
          (currentIndex) =>
            (currentIndex - 1 + currentFilteredDocLinkRows.length) %
            currentFilteredDocLinkRows.length
        )
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        // Why: with zero rows (empty state), Enter must fall through so it
        // behaves as a normal paragraph break instead of silently eating the
        // keystroke. syncDocLinkMenu closes the popover on the next tick.
        if (currentFilteredDocLinkRows.length === 0 || !activeEditorForDocLink) {
          return false
        }
        event.preventDefault()
        const selectedRow =
          currentFilteredDocLinkRows[ctx.selectedDocLinkIndexRef.current] ??
          currentFilteredDocLinkRows[0]
        if (selectedRow) {
          commitRow(activeEditorForDocLink, currentDocLinkMenu, selectedRow)
        }
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        ctx.setDocLinkMenu(null)
        return true
      }
      // Any other key (including ArrowLeft/ArrowRight, Backspace, printable
      // characters) falls through. syncDocLinkMenu re-runs on the next
      // onUpdate/onSelectionUpdate and closes or refreshes the popover based
      // on whether the trigger still matches.
    }

    // ── Slash menu navigation ─────────────────────────
    const currentSlashMenu = ctx.slashMenuRef.current
    if (!currentSlashMenu) {
      return false
    }

    const currentFilteredSlashCommands = ctx.filteredSlashCommandsRef.current

    if (event.key === 'Escape') {
      event.preventDefault()
      ctx.setSlashMenu(null)
      return true
    }

    if (currentFilteredSlashCommands.length === 0) {
      return false
    }

    // Why: handleKeyDown is frozen from the first render, so this closure
    // must read editorRef to get the live editor instance.
    const activeEditor = ctx.editorRef.current
    if (!activeEditor) {
      return false
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      ctx.setSelectedCommandIndex(
        (currentIndex) => (currentIndex + 1) % currentFilteredSlashCommands.length
      )
      return true
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      ctx.setSelectedCommandIndex(
        (currentIndex) =>
          (currentIndex - 1 + currentFilteredSlashCommands.length) %
          currentFilteredSlashCommands.length
      )
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      // Why: this key handler is stable for the editor lifetime, so the ref
      // mirrors the latest highlighted slash-menu item for keyboard picks.
      const selectedCommand = currentFilteredSlashCommands[ctx.selectedCommandIndexRef.current]
      if (selectedCommand) {
        runSlashCommand(
          activeEditor,
          currentSlashMenu,
          selectedCommand,
          () => ctx.handleLocalImagePickRef.current(),
          () => ctx.handleEmojiPickRef.current(currentSlashMenu)
        )
      }
      return true
    }
    return false
  }
}
