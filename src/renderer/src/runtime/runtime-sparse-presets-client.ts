import type { SparsePreset } from '../../../shared/worktree/create-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from './runtime-rpc-client'
import { ipcOrRuntimeTargetForHostId } from './runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../shared/runtime-rpc-error-code'

/** A server-hosted repo's presets live in that server's store; local and SSH repos use this app's. */
function callPresetMethod<T>(
  hostId: ExecutionHostId,
  method: string,
  repoId: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error('The project host is unresolved.')
  }
  // one repo id can be set up on several of this machine's hosts
  const owner = target.kind === 'local' ? { repoHostId: hostId } : {}
  return callRuntimeRpc<T>(
    target,
    method,
    { repo: `id:${repoId}`, ...owner, ...params },
    { timeoutMs: 15_000 }
  )
}

export async function listRuntimeSparsePresets(
  hostId: ExecutionHostId,
  repoId: string
): Promise<SparsePreset[]> {
  const result = await callPresetMethod<{ presets: SparsePreset[] }>(
    hostId,
    'repo.sparsePresets',
    repoId
  )
  return result.presets
}

export async function saveRuntimeSparsePreset(
  hostId: ExecutionHostId,
  args: { repoId: string; id?: string; name: string; directories: string[] }
): Promise<SparsePreset> {
  const result = await callPresetMethod<{ preset: SparsePreset }>(
    hostId,
    'repo.saveSparsePreset',
    args.repoId,
    { ...(args.id ? { id: args.id } : {}), name: args.name, directories: args.directories }
  )
  return result.preset
}

export async function removeRuntimeSparsePreset(
  hostId: ExecutionHostId,
  args: { repoId: string; presetId: string }
): Promise<void> {
  try {
    await callPresetMethod(hostId, 'repo.removeSparsePreset', args.repoId, {
      presetId: args.presetId
    })
  } catch (error) {
    // Servers older than repo.removeSparsePreset can list and save presets but not remove them.
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      throw new Error(
        translate(
          'sparsePreset.updateServerToRemove',
          'Update Quirky on this project’s server to remove its presets.'
        )
      )
    }
    throw error
  }
}
