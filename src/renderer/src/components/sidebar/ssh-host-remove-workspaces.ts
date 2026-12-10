import { getRepoExecutionHostId, toSshExecutionHostId } from '../../../../shared/execution-host'
import { useAppStore } from '@/store'
import { runEnclosingWorktreeRemoval } from '@/store/active-worktree-deselection-intent'
import type { SshHostRemoveResolution } from './ssh-host-remove-resolution'

export type ClearSshHostWorkspacesResult = {
  /** Worktree/repo removals that reported failure ({ ok: false }). Non-empty
   *  means the SSH target should not be reported as fully removed. */
  failedIds: string[]
}

/** Forget children before root repos, collecting failures for the caller. */
async function clearSshHostWorkspacesImpl(
  resolution: SshHostRemoveResolution
): Promise<ClearSshHostWorkspacesResult> {
  const store = useAppStore.getState()
  const failedIds: string[] = []
  // Every workspace in this resolution is pinned to the SSH target being
  // removed, so that target is the host each removal is confirmed against
  // (STA-4343) — a bare id could land on a local checkout at the same path.
  const hostId = toSshExecutionHostId(resolution.targetId)
  for (const worktreeId of resolution.workspaceWorktreeIds) {
    const result = await store.removeWorktree({ id: worktreeId, executionHostId: hostId }, false, {
      mode: 'forget-local'
    })
    if (!result.ok) {
      failedIds.push(worktreeId)
    }
  }

  // Why: removeProject purges renderer state and (in main) is host-scoped. Pass
  // the explicit SSH host id so a repo id shared with the local host resolves to
  // this host's row instead of falling back to the focused host — otherwise the
  // wrong (local) project could be removed and the SSH ghost left behind. For an
  // offline/ghost host this hits the local backend path (no live runtime target),
  // clearing Quirky's records without a successful remote call.
  for (const repoId of resolution.hostRepoIds) {
    try {
      await store.removeProject(repoId, { hostId })
    } catch {
      failedIds.push(repoId)
    }
    // Why: removeProject swallows its own errors and returns void, so the
    // try/catch above can't observe a failure. Verify the host's repo row is
    // actually gone; if it lingers, the removal did not succeed.
    const stillPresent = useAppStore
      .getState()
      .repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
    if (stillPresent && !failedIds.includes(repoId)) {
      failedIds.push(repoId)
    }
  }

  return { failedIds }
}

export async function clearSshHostWorkspaces(
  resolution: SshHostRemoveResolution
): Promise<ClearSshHostWorkspacesResult> {
  return runEnclosingWorktreeRemoval({ hostId: toSshExecutionHostId(resolution.targetId) }, () =>
    clearSshHostWorkspacesImpl(resolution)
  )
}
