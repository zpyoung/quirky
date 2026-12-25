export type PendingEditorReveal = {
  filePath: string
  fileId?: string
  line: number
  column: number
  matchLength: number
  viewStateId?: string
  /** Set for a diff, whose viewer shows the line on this side. */
  diffSide?: 'original' | 'modified'
  canApply?: () => boolean
  onApplied?: () => void
}

/** A heading a `file.md#heading` link asked the opened markdown view to reveal. */
export type PendingMarkdownAnchor = { fileId: string; anchor: string }

export type PendingEditorFocusRequest = {
  fileId: string
  worktreeId: string
  viewStateId: string
  /** What held focus when the open asked; weak so a stale request cannot keep a removed node alive. */
  focusedAtOpen: WeakRef<Element> | null
  expiresAt: number
  token: number
}

// Why: allow slow SSH mounts without leaving an unrelated future remount armed indefinitely.
export const EDITOR_FOCUS_REQUEST_TTL_MS = 30_000
