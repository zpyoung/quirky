import type { TerminalPasteRuntime } from './terminal-paste-model'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../shared/remote-runtime-pty-id'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/worktree-runtime-owner-state'
import type { PtyTransport } from './pty-transport-types'

export function resolveTerminalPasteRuntime({
  platform,
  ptyId
}: {
  platform: NodeJS.Platform
  ptyId: string | null
}): TerminalPasteRuntime {
  if (isRemoteRuntimePtyId(ptyId)) {
    return { platform, runtimeKey: `remote:${ptyId}`, kind: 'remote-runtime' }
  }

  return { platform, runtimeKey: `local:${platform}`, kind: 'local' }
}

/** The server a paste uploads images to: the one its PTY id names, else the workspace owner's. */
export function resolveTerminalPasteRuntimeEnvironmentId(
  state: WorktreeRuntimeOwnerState,
  worktreeId: string,
  transport: Pick<PtyTransport, 'getPtyId'> | null | undefined
): string | null {
  const ptyId = transport?.getPtyId() ?? null
  return (
    (ptyId ? parseRemoteRuntimePtyId(ptyId)?.environmentId : null) ??
    runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
  )
}
