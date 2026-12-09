import { useAppStore } from '@/store'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'

/** The heading a `file.md#heading` link armed for this markdown view, or null. */
export function usePendingMarkdownAnchor(
  fileId: string,
  viewStateId: string,
  worktreeId: string
): PendingMarkdownAnchor | null {
  return useAppStore((s) => {
    const pending = s.pendingMarkdownAnchor
    if (pending?.fileId !== fileId) {
      return null
    }
    // Why: split panes can show the same file; the link opened it in the active group, so only that view takes it.
    const activeGroupId = s.activeGroupIdByWorktree[worktreeId]
    const activeTabId = (s.groupsByWorktree[worktreeId] ?? []).find(
      (group) => group.id === activeGroupId
    )?.activeTabId
    // Why: a view scoped by its file id has no split siblings to disambiguate.
    return activeTabId === undefined || activeTabId === viewStateId || viewStateId === fileId
      ? pending
      : null
  })
}
