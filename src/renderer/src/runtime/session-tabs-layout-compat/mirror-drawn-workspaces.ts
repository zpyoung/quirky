import { parseExecutionHostId } from '../../../../shared/execution-host'
import { buildHostIdByWorktreeId } from '@/lib/workspace-session-host-persistence'
import type { HostIdByWorktreeId } from '@/lib/workspace-session-host-split'
import type { AppState } from '@/store/types'
import { isFrameDrawnServerWorkspace } from '../web-session-tabs-sync/frame-drawn-server-workspace-set'

/**
 * Whether no layout frame draws a workspace: its paired server predates layout streams, so the
 * window builds the tab tree from that server's `session.tabs` and must repair it itself.
 */
export function sessionTabsMirrorDrawsWorkspace(state: AppState): (key: string) => boolean {
  let hostIdOf: HostIdByWorktreeId | null = null
  return (key) => {
    hostIdOf ??= buildHostIdByWorktreeId(state)
    const host = parseExecutionHostId(hostIdOf(key))
    return host?.kind === 'runtime' && !isFrameDrawnServerWorkspace(host.environmentId, key)
  }
}
