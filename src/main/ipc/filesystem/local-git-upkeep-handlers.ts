import { ipcMain } from 'electron'
import type { GitStatusUpstreamRefWatchRequest } from '../git-status-upstream-ref-watch-request'
import {
  appendFolderToGitignore,
  findKnownHugeFolderPathsToIgnore
} from '../../git/huge-folder-ignore'
import { resolveRegisteredWorktreePath } from '../registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../local-worktree-runtime-options'
import { applyGitStatusUpstreamRefWatchRequest } from '../git-status-upstream-ref-watch-request'
import type { FilesystemHandlerContext } from './filesystem-handler-context'

/** Git upkeep of this computer's own checkouts; every other Git operation is a runtime method. */
export function registerLocalGitUpkeepHandlers(context: FilesystemHandlerContext): void {
  const { store } = context
  ipcMain.handle(
    'git:setStatusUpstreamRefWatch',
    (_event, args: GitStatusUpstreamRefWatchRequest): Promise<void> =>
      applyGitStatusUpstreamRefWatchRequest(store, args)
  )

  ipcMain.handle(
    'git:findHugeFoldersToIgnore',
    async (_event, args: { worktreePath: string }): Promise<string[]> => {
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      return findKnownHugeFolderPathsToIgnore(worktreePath, gitOptions)
    }
  )

  ipcMain.handle(
    'git:appendGitignore',
    async (_event, args: { worktreePath: string; folderName: string }): Promise<boolean> => {
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      return appendFolderToGitignore(worktreePath, args.folderName)
    }
  )
}
