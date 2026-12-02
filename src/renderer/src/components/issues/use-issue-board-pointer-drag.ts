import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import { ISSUE_STATUSES, type IssueStatus } from '../../../../shared/issues/issue-types'

const POINTER_DRAG_THRESHOLD = 5
const CLICK_SUPPRESSION_MS = 250
const ISSUE_BOARD_CARD_ATTRIBUTE = 'data-issue-board-card'
const ISSUE_BOARD_COLUMN_ATTRIBUTE = 'data-issue-board-column'

type DragState = {
  pointerId: number
  issueId: string
  startX: number
  startY: number
  card: HTMLElement
  preview: HTMLElement | null
  offsetX: number
  offsetY: number
  started: boolean
}

export type IssueBoardDrop = { issueId: string; status: IssueStatus; x: number; y: number }

function columnStatusAt(x: number, y: number): IssueStatus | null {
  const column = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>(`[${ISSUE_BOARD_COLUMN_ATTRIBUTE}]`)
  const status = column?.getAttribute(ISSUE_BOARD_COLUMN_ATTRIBUTE)
  return ISSUE_STATUSES.find((candidate) => candidate === status) ?? null
}

function createPreview(card: HTMLElement): HTMLElement | null {
  const rect = card.getBoundingClientRect()
  const preview = card.cloneNode(true)
  if (!(preview instanceof HTMLElement)) {
    return null
  }
  preview.style.position = 'fixed'
  preview.style.left = '0'
  preview.style.top = '0'
  preview.style.width = `${rect.width}px`
  preview.style.pointerEvents = 'none'
  preview.style.opacity = '0.85'
  preview.style.zIndex = '60'
  document.body.appendChild(preview)
  return preview
}

/**
 * Pointer-driven card drag between board columns. Mirrors the workspace kanban's custom drag
 * (document-level listeners, a movement threshold, a floating preview, click suppression after a
 * drop) because native HTML5 drag does not survive the Electron renderer's pointer handling.
 */
export function useIssueBoardPointerDrag({
  enabled,
  onDrop
}: {
  enabled: boolean
  onDrop: (drop: IssueBoardDrop) => void
}): {
  draggingIssueId: string | null
  dropStatus: IssueStatus | null
  onBoardPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => void
} {
  const dragRef = useRef<DragState | null>(null)
  const suppressClickUntilRef = useRef(0)
  const onDropRef = useRef(onDrop)
  const [draggingIssueId, setDraggingIssueId] = useState<string | null>(null)
  const [dropStatus, setDropStatus] = useState<IssueStatus | null>(null)
  onDropRef.current = onDrop

  const finish = useCallback((commit: { x: number; y: number } | null) => {
    const state = dragRef.current
    dragRef.current = null
    if (!state) {
      return
    }
    state.preview?.remove()
    document.body.style.userSelect = ''
    setDraggingIssueId(null)
    setDropStatus(null)
    if (!state.started) {
      return
    }
    suppressClickUntilRef.current = performance.now() + CLICK_SUPPRESSION_MS
    const status = commit ? columnStatusAt(commit.x, commit.y) : null
    if (commit && status) {
      onDropRef.current({ issueId: state.issueId, status, x: commit.x, y: commit.y })
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      finish(null)
      return
    }
    const handleMove = (event: PointerEvent): void => {
      const state = dragRef.current
      if (!state || event.pointerId !== state.pointerId) {
        return
      }
      const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY)
      if (!state.started && distance >= POINTER_DRAG_THRESHOLD) {
        state.started = true
        state.preview = createPreview(state.card)
        document.body.style.userSelect = 'none'
        setDraggingIssueId(state.issueId)
      }
      if (!state.started) {
        return
      }
      event.preventDefault()
      if (state.preview) {
        state.preview.style.transform = `translate(${event.clientX - state.offsetX}px, ${event.clientY - state.offsetY}px)`
      }
      setDropStatus(columnStatusAt(event.clientX, event.clientY))
    }
    const handleUp = (event: PointerEvent): void => {
      if (dragRef.current && event.pointerId === dragRef.current.pointerId) {
        finish(event.type === 'pointerup' ? { x: event.clientX, y: event.clientY } : null)
      }
    }
    const handleClick = (event: MouseEvent): void => {
      if (performance.now() <= suppressClickUntilRef.current) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const handleBlur = (): void => finish(null)
    document.addEventListener('pointermove', handleMove, true)
    document.addEventListener('pointerup', handleUp, true)
    document.addEventListener('pointercancel', handleUp, true)
    document.addEventListener('click', handleClick, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      document.removeEventListener('pointermove', handleMove, true)
      document.removeEventListener('pointerup', handleUp, true)
      document.removeEventListener('pointercancel', handleUp, true)
      document.removeEventListener('click', handleClick, true)
      window.removeEventListener('blur', handleBlur)
      finish(null)
    }
  }, [enabled, finish])

  const onBoardPointerDownCapture = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!enabled || event.button !== 0 || !(event.target instanceof Element)) {
        return
      }
      const card = event.target.closest<HTMLElement>(`[${ISSUE_BOARD_CARD_ATTRIBUTE}]`)
      const issueId = card?.getAttribute(ISSUE_BOARD_CARD_ATTRIBUTE)
      if (!card || !issueId) {
        return
      }
      const rect = card.getBoundingClientRect()
      dragRef.current = {
        pointerId: event.pointerId,
        issueId,
        startX: event.clientX,
        startY: event.clientY,
        card,
        preview: null,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        started: false
      }
    },
    [enabled]
  )

  return { draggingIssueId, dropStatus, onBoardPointerDownCapture }
}
