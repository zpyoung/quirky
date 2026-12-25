import { useCallback, useEffect, useRef, useState } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { createRoot } from 'react-dom/client'
import { installDiffCommentZoneMouseDownStopper } from './diff-comment-zone-mouse-events'
import { renderDiffCommentDraftCard } from './diff-comment-zone-card'
import {
  resizeDiffCommentZone,
  DRAFT_ZONE_DEFAULT_HEIGHT,
  type DraftZoneEntry
} from './diff-comment-view-zone-entry'
import { DiffCommentDraftSlot, type CarriedDiffCommentDraft } from './diff-comment-draft-slot'
import { focusNoteCard } from './diff-comment-card-focus'
import { clampLineTargetToLineCount } from './diff-comment-line-range'

export type DiffCommentDraft = {
  lineNumber: number
  startLine?: number
}

export type UseDiffCommentDraftZoneArgs = {
  editor: monacoEditor.ICodeEditor | null
  monacoModelIdentity?: string
  canOpenDraft?: boolean
  onCreateComment?: (args: {
    lineNumber: number
    startLine?: number
    body: string
  }) => Promise<boolean>
  draftPlaceholder?: string
  draftSubmitLabel?: string
  onAddCommentClick?: (args: { lineNumber: number; startLine?: number; top: number }) => void
  /** Pass one held above the diff when the diff itself remounts, or an open draft dies with it. */
  draftSlot?: DiffCommentDraftSlot
}

export type DiffCommentDraftZoneHandle = {
  disposeDraftZone: (focusEditor?: boolean) => void
  isDraftOpen: () => boolean
  onAddCommentClickRef: React.RefObject<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >
}

export function useDiffCommentDraftZone({
  editor,
  monacoModelIdentity,
  canOpenDraft = true,
  onCreateComment,
  draftPlaceholder,
  draftSubmitLabel,
  onAddCommentClick,
  draftSlot: callerDraftSlot
}: UseDiffCommentDraftZoneArgs): DiffCommentDraftZoneHandle {
  const draftZoneRef = useRef<DraftZoneEntry | null>(null)
  const [ownDraftSlot] = useState(() => new DiffCommentDraftSlot())
  // The only copy of a draft between its card being torn down and the replacement mounting.
  const draftSlot = callerDraftSlot ?? ownDraftSlot
  const previousModelIdentityRef = useRef(monacoModelIdentity)
  const reanchorFrameRef = useRef<number | null>(null)
  const onAddCommentClickRef = useRef<
    (args: { lineNumber: number; startLine?: number; top: number }) => void
  >(() => {})

  const onCreateCommentRef = useRef(onCreateComment)
  const onLegacyAddCommentClickRef = useRef(onAddCommentClick)

  useEffect(() => {
    onCreateCommentRef.current = onCreateComment
    onLegacyAddCommentClickRef.current = onAddCommentClick
  }, [onAddCommentClick, onCreateComment])

  const isDraftOpen = useCallback((): boolean => draftZoneRef.current !== null, [])

  const cancelReanchorFrame = useCallback((): void => {
    if (reanchorFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(reanchorFrameRef.current)
    reanchorFrameRef.current = null
  }, [])

  const disposeDraftZone = useCallback((focusEditor = false): void => {
    const entry = draftZoneRef.current
    if (!entry) {
      return
    }
    draftZoneRef.current = null
    if (entry.editor.getModel()) {
      entry.editor.changeViewZones((accessor) => accessor.removeZone(entry.zoneId))
    }
    entry.disposeMouseDownStopper()
    queueMicrotask(() => entry.root.unmount())
    if (focusEditor) {
      entry.editor.focus()
    }
  }, [])

  // Latest restore for callers that outlive a render: the re-anchor frame and a settling submit.
  const restoreDraftRef = useRef<(carried: CarriedDiffCommentDraft) => boolean>(() => false)

  // A save that failed after its card was torn down (model swap, row remount) brings the text back
  // for a retry; an open card means the user already moved on, and the failure toast covers it.
  // Attached only while mounted, so a late failure cannot mount a card nobody disposes.
  useEffect(
    () =>
      draftSlot.attach(
        (carried) => draftZoneRef.current !== null || restoreDraftRef.current(carried)
      ),
    [draftSlot]
  )

  const openDraft = useCallback(
    (requested: DiffCommentDraft, initialBody = '', restored = false): boolean => {
      const model = editor?.getModel()
      if (!editor || !model || !onCreateCommentRef.current || !canOpenDraft) {
        return false
      }
      const draft = clampLineTargetToLineCount(requested, model.getLineCount())

      const noteCard = { heldBy: draftSlot }

      disposeDraftZone()
      editor.changeViewZones((accessor) => {
        const dom = document.createElement('div')
        dom.className = 'quirky-diff-comment-inline'
        const marginDom = document.createElement('div')
        marginDom.className = 'quirky-diff-comment-draft-margin'
        const disposeDomMouseDownStopper = installDiffCommentZoneMouseDownStopper(dom)
        const disposeMarginMouseDownStopper = installDiffCommentZoneMouseDownStopper(marginDom)
        const root = createRoot(dom)
        let didFocus = false
        const delegate: monacoEditor.IViewZone = {
          afterLineNumber: draft.lineNumber,
          heightInPx: DRAFT_ZONE_DEFAULT_HEIGHT,
          domNode: dom,
          marginDomNode: marginDom,
          suppressMouseDown: false,
          onDomNodeTop: () => {
            if (didFocus) {
              return
            }
            const textarea = dom.querySelector<HTMLTextAreaElement>('textarea')
            if (!textarea) {
              return
            }
            didFocus = true
            focusNoteCard(textarea, { restored, card: noteCard })
          }
        }
        const zoneId = accessor.addZone(delegate)
        const entry: DraftZoneEntry = {
          editor,
          zoneId,
          domNode: dom,
          marginDomNode: marginDom,
          delegate,
          root,
          draft,
          body: initialBody,
          submitting: false,
          disposeMouseDownStopper: () => {
            disposeDomMouseDownStopper()
            disposeMarginMouseDownStopper()
          }
        }
        draftZoneRef.current = entry

        renderDiffCommentDraftCard(root, draft, {
          placeholder: draftPlaceholder,
          submitLabel: draftSubmitLabel,
          initialBody,
          restored,
          noteCard,
          onBodyChange: (body) => {
            if (draftZoneRef.current === entry) {
              entry.body = body
            }
          },
          resizeZone: () => {
            if (draftZoneRef.current === entry) {
              resizeDiffCommentZone(editor, entry)
            }
          },
          onCancel: () => disposeDraftZone(true),
          onSubmit: async (body) => {
            const createComment = onCreateCommentRef.current
            if (!createComment) {
              return false
            }
            entry.submitting = true
            let succeeded = false
            try {
              const result = await createComment({
                lineNumber: draft.lineNumber,
                startLine: draft.startLine,
                body
              })
              succeeded = result !== false
              return result
            } finally {
              entry.submitting = false
              if (succeeded) {
                if (draftZoneRef.current === entry) {
                  // Hand focus back to Monaco only if the card still holds it: a slow save can
                  // settle after the user has clicked away, and stealing focus back is worse.
                  disposeDraftZone(entry.domNode.contains(document.activeElement))
                }
              } else if (draftZoneRef.current !== entry) {
                draftSlot.returnFailedSave({ draft, body })
              }
            }
          }
        })
      })
      // Report what actually mounted: the re-anchor frame drops its only copy of the draft on true.
      return draftZoneRef.current !== null
    },
    [canOpenDraft, disposeDraftZone, draftPlaceholder, draftSlot, draftSubmitLabel, editor]
  )

  useEffect(() => {
    restoreDraftRef.current = ({ draft, body }) => openDraft(draft, body, true)
  }, [openDraft])

  // The stash is only cleared once a card actually mounts: the editor may still be mid-refresh
  // when the frame fires, and a later editor/identity change re-schedules from the same stash.
  const scheduleReanchor = useCallback((): void => {
    if (reanchorFrameRef.current !== null) {
      return
    }
    reanchorFrameRef.current = requestAnimationFrame(() => {
      reanchorFrameRef.current = null
      const pending = draftSlot.pending
      if (pending && restoreDraftRef.current(pending)) {
        draftSlot.pending = null
      }
    })
  }, [draftSlot])

  const openDraftFromArgs = useCallback(
    (args: { lineNumber: number; startLine?: number; top: number }): void => {
      if (!canOpenDraft) {
        return
      }
      if (!onCreateCommentRef.current) {
        onLegacyAddCommentClickRef.current?.(args)
        return
      }
      const current = draftZoneRef.current
      const pending = draftSlot.pending
      // A submitting card's text is already on its way to the store; carrying it would post it twice.
      const carriedBody =
        (current && !current.submitting ? current.body : '') || pending?.body || ''
      // The user picked a new anchor, so a scheduled re-anchor must not move the card back afterwards.
      cancelReanchorFrame()
      draftSlot.pending = null
      if (!openDraft({ lineNumber: args.lineNumber, startLine: args.startLine }, carriedBody)) {
        draftSlot.pending = pending
      }
    },
    [canOpenDraft, cancelReanchorFrame, draftSlot, openDraft]
  )

  useEffect(() => {
    onAddCommentClickRef.current = openDraftFromArgs
  }, [openDraftFromArgs])

  useEffect(() => {
    if (previousModelIdentityRef.current === monacoModelIdentity) {
      return
    }
    previousModelIdentityRef.current = monacoModelIdentity
    cancelReanchorFrame()
    const current = draftZoneRef.current
    if (current) {
      // A save in flight owns its text: the settling submit disposes on success and re-opens on
      // failure, so carrying it here would mount a second card that could submit the same note.
      if (!current.submitting) {
        draftSlot.pending = { draft: current.draft, body: current.body }
      }
      disposeDraftZone()
    }
    if (draftSlot.pending) {
      scheduleReanchor()
    }
  }, [cancelReanchorFrame, disposeDraftZone, draftSlot, monacoModelIdentity, scheduleReanchor])

  // A combined-diff model refresh can briefly clear the editor ref before the replacement mounts.
  // Re-anchor any carried draft when that replacement becomes available.
  useEffect(() => {
    if (!editor || !canOpenDraft || !draftSlot.pending) {
      return
    }
    scheduleReanchor()
    return cancelReanchorFrame
  }, [cancelReanchorFrame, canOpenDraft, draftSlot, editor, scheduleReanchor])

  useEffect(() => {
    if (!editor) {
      return
    }
    return () => {
      cancelReanchorFrame()
      // Runs on unmount, and before the identity effect on a same-render swap, so stash here.
      const current = draftZoneRef.current
      if (current && !current.submitting) {
        draftSlot.pending = { draft: current.draft, body: current.body }
      }
      disposeDraftZone(false)
    }
  }, [cancelReanchorFrame, disposeDraftZone, draftSlot, editor])

  return {
    disposeDraftZone,
    isDraftOpen,
    onAddCommentClickRef
  }
}
