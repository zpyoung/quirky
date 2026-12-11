import { getConnectionIdFromState } from '@/lib/connection-owner-resolution'
import type { HttpLinkSourceOwner } from '@/lib/http-link-routing'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import type { AppState } from '@/store/types'

/** The chat transcript has no PTY, so link ownership comes from the session's
 *  workspace: a runtime id wins, then an SSH connection; an unresolved owner
 *  stays 'unknown' rather than claiming local. */
export function resolveNativeChatHttpLinkSourceOwner(
  state: AppState,
  worktreeId: string
): HttpLinkSourceOwner {
  const runtimeEnvironmentId = runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
  if (runtimeEnvironmentId) {
    return { kind: 'runtime', runtimeEnvironmentId }
  }
  const connectionId = getConnectionIdFromState(state, worktreeId)
  if (connectionId === undefined) {
    return { kind: 'unknown' }
  }
  return connectionId === null ? { kind: 'local' } : { kind: 'ssh', connectionId }
}
