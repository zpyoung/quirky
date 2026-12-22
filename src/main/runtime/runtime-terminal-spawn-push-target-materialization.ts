import { materializeWorktreePushTargetRemote } from '../ipc/worktree-remote'
import type { GitPushTarget } from '../../shared/worktree/types'
import type { Repo } from '../../shared/repo-types'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreePushTargetStore } from '../ipc/worktree-push-target-cleanup'

// Why (#17828): a fork-PR remote deferred at worktree-create time must exist before an
// autonomous agent's raw git commands run in a freshly opened terminal -- "sync through
// Quirky first" isn't an option mid-task. Fires on every terminal spawn into the worktree;
// materialize() is already a no-op once the remote exists, so repeat spawns cost one probe.
// Never awaited by callers: terminal spawn must not block on remote-add/fetch network I/O.
export function triggerTerminalSpawnPushTargetMaterialization(
  worktreePath: string,
  pushTarget: GitPushTarget | undefined,
  repo: Repo | null | undefined,
  store: WorktreePushTargetStore | null | undefined,
  repoId?: string,
  worktreeId?: string
): void {
  // A server's own `runtime:` stamp runs here too; only an `ssh:` row's git runs elsewhere.
  const hostId = repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
  if (
    !pushTarget?.remoteUrl ||
    pushTarget.remoteCreated ||
    (repo && getRepoRoutingConnectionId(repo))
  ) {
    return
  }
  materializeWorktreePushTargetRemote(
    worktreePath,
    pushTarget,
    store,
    repoId,
    worktreeId ? hostWorktreeTarget({ id: worktreeId, hostId }) : undefined
  ).catch((error: unknown) => {
    console.warn(
      `[terminal-spawn] failed to materialize push target remote for ${worktreePath}:`,
      error
    )
  })
}
