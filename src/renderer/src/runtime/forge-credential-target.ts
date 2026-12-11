import { getRepoExecutionHostId, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { parseHostAuthorityKey } from '../../../shared/host-authority'
import type { Repo } from '../../../shared/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import type { TaskSourceContext } from '../../../shared/task-source-context'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

export type ForgeRepoSelector = {
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  /** The repo's or workspace's own host, from its row. */
  repoOwnerExecutionHostId?: string
}

function forgeOwnerMismatch(): Error {
  return new Error(
    translate(
      'auto.runtime.forgeCredentialTarget.ownerMismatch',
      'The review and repository are owned by different machines. Reopen the workspace and try again.'
    )
  )
}

/** Forge credentials live on the paired owner, or on this computer for a direct SSH repo. */
export function forgeCredentialTarget(
  selector: Pick<ForgeRepoSelector, 'sourceContext' | 'repoOwnerExecutionHostId'>
): RuntimeClientTarget {
  const source = selector.sourceContext?.hostId
  const owner = selector.repoOwnerExecutionHostId
  if (source && owner && source !== owner) {
    throw forgeOwnerMismatch()
  }
  const hostId = source || owner
  if (!hostId) {
    return { kind: 'local' }
  }
  const authority = parseHostAuthorityKey(hostId)
  if (!authority) {
    throw new Error(
      translate(
        'auto.runtime.forgeCredentialTarget.unknownHost',
        'The machine that owns this repository is not known yet. Reconnect it and try again.'
      )
    )
  }
  return authority.endpoint.kind === 'environment'
    ? { kind: 'environment', environmentId: authority.endpoint.environmentId }
    : { kind: 'local' }
}

/**
 * A workspace's forge owner. An SSH workspace behind a paired server keeps `ssh:t` as its host and
 * names the server separately; that server holds the credentials, not this computer.
 */
export function forgeOwnerHostIdForWorkspace(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'>,
  worktree: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'> | null | undefined
): string {
  const repoHost = getRepoExecutionHostId(repo)
  const serverId = worktree?.runtimeOwnerEnvironmentId?.trim()
  const worktreeHost = serverId ? toRuntimeExecutionHostId(serverId) : worktree?.hostId
  if (worktreeHost && worktreeHost !== repoHost) {
    throw forgeOwnerMismatch()
  }
  return repoHost
}
