import { getStoredRepoSshConnectionId } from '../../repo-execution-host'
import { ipcMain } from 'electron'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { isFolderRepo } from '../../../shared/repo-kind'
import { inspectWorkspaceHooks } from '../../workspace-hook-inspection'
import { resolveRepoForExecutionHost } from '../worktrees/repo-host-ownership'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { readCreateSourceSetupHooks } from '../../create-source-setup-hooks'

export function registerWorktreeHookCheckHandler(context: WorktreeIpcContext): void {
  const { store } = context

  ipcMain.handle(
    'hooks:check',
    async (_event, args: { repoId: string; hostId?: ExecutionHostId; setupBaseRef?: string }) => {
      const repo = resolveRepoForExecutionHost(store, args.repoId, args.hostId)
      if (!repo) {
        const repoIdExists = store.getRepos().some((candidate) => candidate.id === args.repoId)
        // Why: callers treat inspection errors as "skip", so a requested/ambiguous host must report error (fail closed), not hook-free.
        return {
          status: args.hostId || repoIdExists ? 'error' : 'ok',
          hasHooks: false,
          hooks: null,
          mayNeedUpdate: false
        }
      }
      if (getStoredRepoSshConnectionId(repo)) {
        // Why: this process serves no SSH filesystem.
        return {
          status: 'error',
          hasHooks: false,
          hooks: null,
          mayNeedUpdate: false
        }
      }
      if (typeof args.setupBaseRef === 'string' && args.setupBaseRef.length <= 1024) {
        const source = await readCreateSourceSetupHooks(repo, args.setupBaseRef)
        if (source) {
          return { status: 'ok', ...source }
        }
      }

      const inspected = await inspectWorkspaceHooks(repo.path)
      return isFolderRepo(repo) && inspected.hooks
        ? { ...inspected, hooks: { scripts: inspected.hooks.scripts } }
        : inspected
    }
  )
}
