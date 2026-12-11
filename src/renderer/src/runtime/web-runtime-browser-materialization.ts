import type { AppState } from '@/store/types'

type BrowserMaterializationState = Pick<
  AppState,
  | 'browserPagesByWorkspace'
  | 'browserTabsByWorktree'
  | 'remoteBrowserPageHandlesByPageId'
  | 'unifiedTabsByWorktree'
>

export function hasMaterializedWebRuntimeBrowserPage(
  state: BrowserMaterializationState,
  environmentId: string,
  worktreeId: string,
  remotePageId: string,
  expectedGroupId?: string
): boolean {
  return (
    findMaterializedWebRuntimeBrowserTab(
      state,
      environmentId,
      worktreeId,
      remotePageId,
      expectedGroupId
    ) !== undefined
  )
}

export function findMaterializedWebRuntimeBrowserTab(
  state: BrowserMaterializationState,
  environmentId: string,
  worktreeId: string,
  remotePageId: string,
  expectedGroupId?: string
) {
  for (const workspace of state.browserTabsByWorktree[worktreeId] ?? []) {
    const hasRemotePage = (state.browserPagesByWorkspace[workspace.id] ?? []).some((page) => {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      // Why: a staged handle is this client's own optimistic guess, not proof the host published
      // the page — treating it as materialized would let the create path confirm itself.
      return (
        handle?.environmentId === environmentId &&
        handle.remotePageId === remotePageId &&
        handle.staged !== true
      )
    })
    if (!hasRemotePage) {
      continue
    }
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
      (candidate) =>
        candidate.contentType === 'browser' &&
        candidate.entityId === workspace.id &&
        (!expectedGroupId || candidate.groupId === expectedGroupId)
    )
    if (tab) {
      return tab
    }
  }
  return undefined
}
