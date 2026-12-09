import type { Repo } from '../shared/repo-types'
import { getRepoExecutionHostId, getRepoSshConnectionId } from '../shared/execution-host'
import { isFolderRepo } from '../shared/repo-kind'
import { hasConfirmedNoCheckoutAtRoot } from './git/git-checkout-absence'
import { runWorktreeChangeInvalidators } from './ipc/worktree-change-invalidators'
import type { Store } from './persistence'

export async function reopenProjectAsFolder(
  store: Pick<Store, 'getRepos' | 'updateRepo'>,
  repo: Repo
): Promise<Repo> {
  if (
    isFolderRepo(repo) ||
    getRepoSshConnectionId(repo) ||
    !(await hasConfirmedNoCheckoutAtRoot(repo.path))
  ) {
    return repo
  }
  const current = store
    .getRepos()
    .find(
      (candidate) =>
        candidate.id === repo.id &&
        getRepoExecutionHostId(candidate) === getRepoExecutionHostId(repo)
    )
  if (!current || current.path !== repo.path) {
    throw new Error('The project changed while opening the folder. Open it again.')
  }
  if (isFolderRepo(current)) {
    return current
  }
  const updated = store.updateRepo(current, { kind: 'folder' })
  if (!updated) {
    throw new Error('The project changed while opening the folder. Open it again.')
  }
  runWorktreeChangeInvalidators(updated.id)
  return updated
}
