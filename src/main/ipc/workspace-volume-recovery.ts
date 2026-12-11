import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { Store } from '../persistence'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { getExternalVolumeRoot, onExternalVolumesMounted } from './external-volume-mounts'
import { computeWorkspaceRoot, getWorktreePathSettings } from './worktree-logic'
import { runWorktreeChangeInvalidators } from './worktree-change-invalidators'

export function watchWorkspaceVolumes(
  store: Store,
  onAffected: (repoIds: readonly string[]) => void
): () => void {
  return onExternalVolumesMounted((volumes) => {
    const affected = new Set<string>()
    const mounted = (path: string): boolean => {
      const volume = getExternalVolumeRoot(path)
      return volume !== undefined && volumes.has(volume)
    }
    for (const id of Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID))) {
      const locator = splitWorktreeId(id)
      if (locator && mounted(locator.worktreePath)) {
        affected.add(locator.repoId)
      }
    }
    const settings = store.getSettings()
    const changed: string[] = []
    for (const repo of store.getRepos()) {
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      if (
        affected.has(repo.id) ||
        mounted(repo.path) ||
        mounted(computeWorkspaceRoot(repo.path, getWorktreePathSettings(repo, settings)))
      ) {
        runWorktreeChangeInvalidators(repo.id)
        changed.push(repo.id)
      }
    }
    if (changed.length) {
      onAffected(changed)
    }
  })
}
