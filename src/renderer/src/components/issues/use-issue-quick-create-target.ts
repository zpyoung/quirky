import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { useIssuesDefaultTarget } from './use-issues-default-target'

export type IssueDialogTarget = {
  target: IssueTarget
  environmentId: string | undefined
}

function hasTarget(target: IssueTarget | undefined): target is IssueTarget {
  return Boolean(target?.workspace || target?.project || target?.group)
}

/**
 * Where a dialog opened by `requestIssueQuickCreate` or `requestIssueStartWork` files or finds
 * issues: the page that asked, else the open Issues page, else the active worktree's project.
 */
export function useIssueDialogTarget(targetKey: string | null): IssueDialogTarget | null {
  const requested = useAppStore((state) => (targetKey ? state.issuesTargets[targetKey] : undefined))
  const activeView = useAppStore((state) => state.activeView)
  const pageData = useAppStore((state) => state.issuesPageData)
  const fallback = useIssuesDefaultTarget()
  if (requested) {
    return { target: requested.target, environmentId: requested.environmentId }
  }
  if ((activeView === 'issues' || activeView === 'ledger') && hasTarget(pageData.target)) {
    return { target: pageData.target, environmentId: pageData.environmentId }
  }
  return fallback && hasTarget(fallback.target)
    ? { target: fallback.target, environmentId: fallback.environmentId }
    : null
}

/** `path` or `path:line` of the file open in the active editor tab, when it belongs to `target`'s workspace. */
export function activeEditorIssueLocation(
  state: Pick<AppState, 'activeTabType' | 'activeFileId' | 'openFiles' | 'editorCursorLine'>,
  target: IssueTarget
): string | undefined {
  if (state.activeTabType !== 'editor' || !state.activeFileId) {
    return undefined
  }
  const file = state.openFiles.find((candidate) => candidate.id === state.activeFileId)
  if (
    !file ||
    file.mode !== 'edit' ||
    file.isUntitled ||
    !file.relativePath ||
    file.worktreeId !== target.workspace
  ) {
    return undefined
  }
  const line = state.editorCursorLine[file.id]
  return line && line > 0 ? `${file.relativePath}:${line}` : file.relativePath
}
