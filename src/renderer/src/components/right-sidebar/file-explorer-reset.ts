import type { RightSidebarExplorerView } from '../../../../shared/ui-chrome-types'
import { isMacProtectedWatchRoot } from '@/lib/passive-macos-app-data-access'

export function getVisibleFileExplorerWorktreePath({
  explorerView,
  rightSidebarOpen,
  worktreePath
}: {
  explorerView: RightSidebarExplorerView
  rightSidebarOpen: boolean
  worktreePath: string | null
}): string | null {
  // Why: Contents search keeps the file pane mounted, but hidden file trees
  // must not trigger passive file loads or macOS app-data probes.
  return rightSidebarOpen && explorerView === 'files' ? worktreePath : null
}

/** The watch keeps listening through a search, except on a local macOS app-data store root. */
export function getListeningFileExplorerWorktreePath({
  rightSidebarOpen,
  worktreePath,
  searchActive,
  isLocalHost
}: {
  rightSidebarOpen: boolean
  worktreePath: string | null
  searchActive: boolean
  isLocalHost: boolean
}): string | null {
  return rightSidebarOpen && !(searchActive && isMacProtectedWatchRoot(worktreePath, isLocalHost))
    ? worktreePath
    : null
}

export function shouldResetFileExplorerForVisibleWorktree(
  lastResetWorktreePath: string | null,
  visibleWorktreePath: string | null
): visibleWorktreePath is string {
  return visibleWorktreePath !== null && lastResetWorktreePath !== visibleWorktreePath
}
