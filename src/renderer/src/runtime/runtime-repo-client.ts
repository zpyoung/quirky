import type { BaseRefSearchResult } from '../../../shared/repo-types'
import { legacyBaseRefSearchResult } from '../../../shared/base-ref-search-result'
import { callRuntimeRpc } from './runtime-rpc-client'
import { ipcOrRuntimeTargetForHostId } from './runtime-client-target'
import { isRuntimeRepoRefSearchQueryWithinLimit } from './runtime-repo-search-bounds'
import type { ExecutionHostId } from '../../../shared/execution-host'

/** The repo's own host: a server's runtime, or this app for local and SSH repos. */
function callRepoRefMethod<T>(
  hostId: ExecutionHostId,
  method: string,
  params: { repo: string; query?: string; limit?: number }
): Promise<T> {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error('The project host is unresolved.')
  }
  // one repo id can be set up on several of this machine's hosts
  const owner = target.kind === 'local' ? { repoHostId: hostId } : {}
  return callRuntimeRpc<T>(target, method, { ...params, ...owner }, { timeoutMs: 15_000 })
}

export type RuntimeRepoBaseRefDefault = {
  defaultBaseRef: string | null
  remoteCount: number
}

export async function getRuntimeRepoBaseRefDefault(
  hostId: ExecutionHostId,
  repoId: string
): Promise<RuntimeRepoBaseRefDefault> {
  return callRepoRefMethod(hostId, 'repo.baseRefDefault', { repo: repoId })
}

export async function searchRuntimeRepoBaseRefs(
  hostId: ExecutionHostId,
  repoId: string,
  query: string,
  limit: number
): Promise<string[]> {
  if (!isRuntimeRepoRefSearchQueryWithinLimit(query)) {
    return []
  }
  const result = await callRepoRefMethod<{ refs: string[] }>(hostId, 'repo.searchRefs', {
    repo: repoId,
    query,
    limit
  })
  return result.refs
}

export async function searchRuntimeRepoBaseRefDetails(
  hostId: ExecutionHostId,
  repoId: string,
  query: string,
  limit: number
): Promise<BaseRefSearchResult[]> {
  if (!isRuntimeRepoRefSearchQueryWithinLimit(query)) {
    return []
  }
  const result = await callRepoRefMethod<{ refs: string[]; refDetails?: BaseRefSearchResult[] }>(
    hostId,
    'repo.searchRefs',
    { repo: repoId, query, limit }
  )
  return result.refDetails ?? result.refs.map(legacyBaseRefSearchResult)
}
