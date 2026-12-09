import type { BrowserWindow } from 'electron'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { Store } from '../persistence'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { getExternalVolumeRoot, onExternalVolumesMounted } from './external-volume-mounts'
import { computeWorkspaceRoot, getWorktreePathSettings } from './worktree-logic'
import { runWorktreeChangeInvalidators } from './worktree-change-invalidators'
import { notifyWatchedWorktreeCatalogChanged } from './watched-worktree-catalog-notification'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from './worktree-base-directory-watcher'

export function watchWorkspaceVolumes(store: Store, window: BrowserWindow): void {
  if (typeof window.once !== 'function') {
    return
  }
  const unsubscribe = onExternalVolumesMounted((volumes) => {
    if (window.isDestroyed()) {
      return
    }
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
    let changed = false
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
        notifyWatchedWorktreeCatalogChanged(window, repo.id)
        changed = true
      }
    }
    if (changed) {
      scheduleCurrentWorktreeBaseDirectoryWatcherSync()
    }
  })
  window.once('closed', unsubscribe)
}
