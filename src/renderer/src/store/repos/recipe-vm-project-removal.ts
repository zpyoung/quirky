import {
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { AppState } from '../types'
import { cleanupEphemeralVmRuntimesForDeleted } from '@/lib/ephemeral-vm-runtime-cleanup'
import {
  getPairedRecipeVmEnvironmentId,
  getRecipeVmSshTargetForHost
} from '@/lib/recipe-vm-managed-host'

type RecipeVmRemovalTargets = {
  knownServerTarget: string | null
  directTarget: string | null
  pairedEnvironmentId: string | null
}

export function getRecipeVmRemovalTargets(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId
): RecipeVmRemovalTargets | null {
  const knownServerTarget = getRecipeVmSshTargetForHost(state.runtimeEnvironments, ownerHostId)
  const hasProvisionedRoot = (state.worktreesByRepo[ownerRepo.id] ?? []).some(
    (worktree) =>
      (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === ownerHostId &&
      worktree.ephemeralVmCheckoutMode === 'provisioned-root'
  )
  const directTarget =
    ownerRepo.connectionId && isRuntimeOwnedSshTargetId(ownerRepo.connectionId)
      ? ownerRepo.connectionId
      : null
  const pairedEnvironmentId = getPairedRecipeVmEnvironmentId(state.runtimeEnvironments, ownerHostId)
  if (!knownServerTarget && !hasProvisionedRoot && !directTarget && !pairedEnvironmentId) {
    return null
  }
  return { knownServerTarget, directTarget, pairedEnvironmentId }
}

/**
 * Destroys the recipe VM behind a project before the project is removed, so it never leaks.
 * `false` (synchronously) when no VM backs it; otherwise resolves true when the project lived
 * on the VM's own server, which the VM took with it.
 */
export function destroyRecipeVmBeforeProjectRemoval(
  state: Pick<AppState, 'runtimeEnvironments' | 'worktreesByRepo'>,
  ownerRepo: Pick<Repo, 'id' | 'connectionId'>,
  ownerHostId: ExecutionHostId,
  workspaceIds: string[]
): Promise<boolean> | false {
  const targets = getRecipeVmRemovalTargets(state, ownerRepo, ownerHostId)
  if (!targets) {
    return false
  }
  if (targets.pairedEnvironmentId) {
    return destroyPairedRecipeVm(ownerHostId, targets.pairedEnvironmentId, ownerRepo.id)
  }
  return destroyRecipeVm(ownerHostId, workspaceIds, targets.knownServerTarget, targets.directTarget)
}

async function destroyPairedRecipeVm(
  ownerHostId: ExecutionHostId,
  environmentId: string,
  repoId: string
): Promise<boolean> {
  // Why by repo: other projects added to this server must not take the VM down, and the worktree
  // catalog may not be loaded.
  const projectRuntimes = (await window.api.ephemeralVm.listRuntimes()).flatMap((runtime) =>
    runtime.cleanupStatus !== 'succeeded' &&
    runtime.runtimeEnvironmentId === environmentId &&
    runtime.workspaceId !== undefined &&
    getRepoIdFromWorktreeId(runtime.workspaceId) === repoId
      ? [{ id: runtime.id, workspaceId: runtime.workspaceId }]
      : []
  )
  if (projectRuntimes.length === 0) {
    return false
  }
  const cleanup = await cleanupEphemeralVmRuntimesForDeleted({
    hostScopedWorkspaces: projectRuntimes.map(({ workspaceId }) => ({
      workspaceId,
      executionHostId: ownerHostId
    }))
  })
  if (projectRuntimes.some(({ id }) => !cleanup.destroyedRuntimeIds.includes(id))) {
    throw vmNotDestroyedError()
  }
  return true
}

function vmNotDestroyedError(): Error {
  return new Error('The cloud VM could not be destroyed. Retry cleanup before removing it.')
}

async function destroyRecipeVm(
  ownerHostId: ExecutionHostId,
  workspaceIds: string[],
  knownServerTarget: string | null,
  directTarget: string | null
): Promise<boolean> {
  const serverTarget =
    knownServerTarget ??
    // Why: the renderer's catalog may predate the server the VM's first connect deployed.
    (ownerHostId.startsWith('runtime:')
      ? getRecipeVmSshTargetForHost(await window.api.runtimeEnvironments.list(), ownerHostId)
      : null)
  const targetId = serverTarget ?? directTarget
  if (!targetId) {
    return false
  }
  // Why host-scoped: another VM's server can publish the same raw workspace id.
  const cleanup = await cleanupEphemeralVmRuntimesForDeleted({
    hostScopedWorkspaces: workspaceIds.map((workspaceId) => ({
      workspaceId,
      executionHostId: ownerHostId
    })),
    runtimeOwnedSshTargetIds: [targetId]
  })
  if (cleanup.retainedSshTargetIds.includes(targetId)) {
    throw vmNotDestroyedError()
  }
  return serverTarget !== null
}
