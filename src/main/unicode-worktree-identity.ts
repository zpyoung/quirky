import type { Repo } from '../shared/repo-types'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import { isFolderRepo } from '../shared/repo-kind'
import { composeWorktreeId, splitWorktreeId } from '../shared/worktree/id'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import type { Store } from './persistence'
import {
  hostWorktreeTargetForRepo,
  type HostQualifiedWorktreeMetaStore
} from './persistence/host-qualified-worktree-meta'
import type { WorktreeMeta } from '../shared/worktree/meta-types'

type AdoptionStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
}

export function adoptUnicodeWorktreeIdentities(
  store: AdoptionStore,
  repo: Repo,
  rows: readonly GitWorktreeInfo[],
  metadata: Record<string, WorktreeMeta>
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    process.platform !== 'darwin' ||
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    !rows.some(({ path }) => /[^\x00-\x7f]/.test(path))
  ) {
    return false
  }
  const current = new Map<string, string | null>()
  for (const { path } of rows) {
    const canonical = path.normalize('NFC')
    current.set(canonical, current.has(canonical) ? null : composeWorktreeId(repo.id, path))
  }
  const stale = new Map<string, string | null>()
  for (const id of Object.keys(metadata)) {
    const locator = splitWorktreeId(id)
    if (locator?.repoId !== repo.id) {
      continue
    }
    const target = current.get(locator.worktreePath.normalize('NFC'))
    if (target && target !== id) {
      stale.set(target, stale.has(target) ? null : id)
    }
  }
  let adopted = false
  const deadline = performance.now() + 3
  for (const [target, source] of stale) {
    if (source && store.adoptWorktreeIdentity(hostWorktreeTargetForRepo(source, repo), target)) {
      adopted = true
    }
    if (performance.now() > deadline) {
      break
    }
  }
  return adopted
}
