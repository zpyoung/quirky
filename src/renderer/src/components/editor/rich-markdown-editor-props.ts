import type React from 'react'
import type { MarkdownDocument } from '../../../../shared/filesystem-entry-types'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'

export type RichMarkdownEditorProps = {
  fileId: string
  viewStateId: string
  content: string
  filePath: string
  worktreeId: string
  externalSshTargetId?: string
  runtimeEnvironmentId?: string | null
  scrollCacheKey: string
  onContentChange: (content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onSave: (content: string) => void
  onOpenDocLink?: (target: string) => void
  markdownDocuments?: MarkdownDocument[]
  showTableOfContents?: boolean
  onCloseTableOfContents?: () => void
  markdownAnnotationsEnabled?: boolean
  markdownAnnotationFilePath?: string
  markdownSourceLineOffset?: number
  markdownReviewContent?: string
  // Why: front-matter is stripped from the rich editor's content but we still
  // want it visible to the user. It renders between the toolbar and the editor
  // surface so the formatting toolbar stays at the top of the pane.
  headerSlot?: React.ReactNode
  /** A `file.md#heading` link's heading for this view; the editor scrolls there once and consumes it. */
  pendingAnchor?: PendingMarkdownAnchor | null
  /** Called once the editor used `pendingAnchor`, found or not, so the owner can consume it. */
  onPendingAnchorSettled?: () => void
}
