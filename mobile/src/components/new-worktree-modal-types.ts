import type { ExecutionHostId } from '../../../src/shared/execution-host'
import type { Repo as SharedRepo } from '../../../src/shared/repo-types'
import type { RpcClient } from '../transport/rpc-client'
import type { SetupHookTrust } from '../tasks/setup-hook-trust'
import { resolveRepoBadgeColor } from '../../../src/shared/repo-badge-color'

export type MobileWorkspaceRepo = Pick<SharedRepo, 'id' | 'displayName' | 'path'> &
  Partial<
    Pick<
      SharedRepo,
      | 'badgeColor'
      | 'connectionId'
      | 'executionHostId'
      | 'kind'
      | 'upstream'
      | 'repoIcon'
      | 'gitRemoteIdentity'
      | 'projectGroupId'
      | 'tags'
    >
  >

export type NewWorktreeModalProps = {
  visible: boolean
  client: RpcClient | null
  hostId?: string
  /** The host list's badge labels, so a run target reads as its row does. */
  hostLabelById?: ReadonlyMap<ExecutionHostId, string>
  existingWorktreePaths?: readonly string[]
  existingWorktrees?: readonly { repoId: string; branch: string }[]
  openExternalUrl: (url: string) => void
  onCreated: (
    worktreeId: string,
    name: string,
    warning?: string,
    executionHost?: ExecutionHostId
  ) => void
  onClose: () => void
}

export type SetupRunPolicy = 'ask' | 'run-by-default' | 'skip-by-default'

export type SetupHookDetails = {
  repoId: string
  command: string | null
  source: string | null
  trust: SetupHookTrust | null
  runPolicy: SetupRunPolicy
}

export function getMobileWorkspaceRepoBadgeColor(repo: MobileWorkspaceRepo | null): string {
  return resolveRepoBadgeColor(repo?.badgeColor)
}
