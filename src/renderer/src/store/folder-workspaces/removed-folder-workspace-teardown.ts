import type { AppState } from '../types'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  deleteWorkspaceChatDrafts,
  type WorkspaceChatDraftKeys
} from '../slices/worktrees/teardown/removed-worktree-chat-drafts'

/** Drops this client's tabs and drafts once no host lists the folder workspace any more. */
export async function tearDownRemovedFolderWorkspace(
  get: () => AppState,
  folderWorkspaceId: string,
  chatDraftKeys: WorkspaceChatDraftKeys
): Promise<void> {
  if (get().folderWorkspaces.some((workspace) => workspace.id === folderWorkspaceId)) {
    return
  }
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  // Folder workspaces use the same browser registry key as worktrees;
  // tear down Chromium guests before purging the remaining renderer state.
  await Promise.resolve(get().shutdownWorktreeBrowsers(workspaceKey))
  // Why here too: a server-hosted folder's local pages use this desktop's profile, which the server can't reach.
  void get().deleteManagedBrowserSessionProfile({ kind: 'worktree', id: workspaceKey })
  get().purgeWorktreeTerminalState([workspaceKey])
  deleteWorkspaceChatDrafts(chatDraftKeys)
}
