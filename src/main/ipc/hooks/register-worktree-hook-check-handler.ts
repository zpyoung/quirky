import { getStoredRepoSshConnectionId } from '../../repo-execution-host'
import { ipcMain } from 'electron'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { isFolderRepo } from '../../../shared/repo-kind'
import { hasHooksFile, loadHooks, hasUnrecognizedQuirkyYamlKeys } from '../../hooks'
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

      const has = hasHooksFile(repo.path)
      const loaded = has ? loadHooks(repo.path) : null
      const hooks = isFolderRepo(repo) && loaded ? { scripts: loaded.scripts } : loaded
      // Why: unrecognised top-level keys mean the file is well-formed but from a newer Quirky; suggest updating rather than "could not be parsed".
      const mayNeedUpdate = has && !hooks && hasUnrecognizedQuirkyYamlKeys(repo.path)
      return {
        status: 'ok',
        hasHooks: has,
        hooks,
        mayNeedUpdate
      }
    }
  )
}
