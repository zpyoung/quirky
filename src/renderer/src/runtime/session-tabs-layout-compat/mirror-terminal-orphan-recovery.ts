import type { RuntimeMobileSessionTabsResult } from '../../../../shared/runtime-types'
import { recoverWebSessionTerminalOrphansBeforeApply } from '../web-session-terminal-orphan-recovery'
import { isFrameDrawnServerWorkspace } from '../web-session-tabs-sync/frame-drawn-server-workspaces'

/** Orphan recovery for frames the mirror reconciles; a frame-drawn workspace's terminals are not the mirror's to adopt. */
export function recoverMirroredTerminalOrphansBeforeApply(
  ...args: Parameters<typeof recoverWebSessionTerminalOrphansBeforeApply>
): Promise<RuntimeMobileSessionTabsResult | null> {
  const [, frame, environmentId] = args
  // recovery claims host surfaces for local tabs frames drew.
  if (isFrameDrawnServerWorkspace(environmentId, frame.worktree)) {
    return Promise.resolve(frame)
  }
  return recoverWebSessionTerminalOrphansBeforeApply(...args)
}
