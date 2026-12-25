import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import type { DecoratedDiffComment } from '../diff-comments/decorated-diff-comment'
import type { UnsavedDiffNotes } from '../diff-comments/unsaved-diff-notes'
import type { DiffSection } from './diff-section-types'

export type DiffSectionItemProps = {
  section: DiffSection
  index: number
  isBranchMode: boolean
  sideBySide: boolean
  isDark: boolean
  sectionHeight: number | undefined
  worktreeId?: string
  loadSection: (index: number) => void
  loadDeferredSection?: (index: number) => void
  retrySection: (index: number) => void
  toggleSection: (index: number) => void
  openSection: (index: number) => void
  openSectionTitle: string
  onOpenPreview?: (section: DiffSection, index: number) => void
  renderHeaderTrailingContent?: (section: DiffSection, index: number) => ReactNode
  onAddLineComment?: (
    section: DiffSection,
    args: { lineNumber: number; startLine?: number; body: string }
  ) => Promise<boolean>
  addLineCommentLabel?: string
  addLineCommentPlaceholder?: string
  inlineComments?: readonly DecoratedDiffComment[]
  /** Held above the row, which remounts when its content reloads, collapses or scrolls away. */
  unsavedNotes?: UnsavedDiffNotes
  getCommentableLineNumbers?: (section: DiffSection) => readonly number[] | undefined
  /** Lines of this section to bring on screen and mark. */
  cited?: CitedPassages | null
  setSectionHeights: Dispatch<SetStateAction<Record<number, number>>>
  setSections: Dispatch<SetStateAction<DiffSection[]>>
  modifiedEditorsRef: MutableRefObject<Map<number, monacoEditor.IStandaloneCodeEditor>>
  /** `overwrite` comes only from the section's conflict bar. */
  handleSectionSaveRef: MutableRefObject<(index: number, mode?: 'overwrite') => Promise<void>>
}
