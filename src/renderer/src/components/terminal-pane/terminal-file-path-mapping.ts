import { useAppStore } from '@/store'
import { getConnectionId } from '@/lib/connection-context'
import { resolveWorktreeOperationRouteResult } from '@/lib/worktree-operation-route'
import {
  buildWorkspaceFileContext,
  canClientOsOpenWorkspaceFile
} from '@/lib/workspace-file-host-routing'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/file-owner-runtime-target'
import type { RuntimeFileOperationArgs } from '@/runtime/runtime-file-client-types'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import { terminalFileSourceHost } from './terminal-worktree-path-link'

export type TerminalFileContext = RuntimeFileOperationArgs & {
  /** False when no single owner names the terminal's host; file operations must refuse, not go local. */
  sourceHostResolved: boolean
}

export function shouldOpenTerminalFileWithSystemDefault(fileContext: TerminalFileContext): boolean {
  // Why: an unresolved owner has no connectionId either, which would otherwise read as local.
  return fileContext.sourceHostResolved && canClientOsOpenWorkspaceFile(fileContext)
}

// Why its own module: resolving a link's host path must not load the open flow (worktree activation).
export function getTerminalFileContext(
  worktreeId: string,
  worktreePath: string,
  runtimeEnvironmentId?: string | null
): TerminalFileContext {
  const state = useAppStore.getState()
  if (
    runtimeEnvironmentId === undefined &&
    worktreeId &&
    !getRuntimeTargetForWorktreeOwner(state, worktreeId)
  ) {
    // Why: rows disagree on the owner; the local target is a placeholder every caller refuses.
    return {
      target: { kind: 'local' },
      worktreeId,
      worktreePath,
      sourceHostResolved: false
    }
  }
  const context = buildWorkspaceFileContext(worktreeId, worktreePath, runtimeEnvironmentId)
  const sourceHost = terminalFileSourceHost(state, context)
  if (!sourceHost) {
    // Why: the connection lookup ignores detected rows, so its local `null` must not override an
    // owner the full resolver found ambiguous; only a missing route may defer to it.
    const ambiguous =
      Boolean(worktreeId) &&
      resolveWorktreeOperationRouteResult(state, worktreeId).kind === 'ambiguous'
    return {
      ...context,
      sourceHostResolved: !ambiguous && getConnectionId(worktreeId || null) === null
    }
  }
  // Why: same-id rows on several hosts leave connectionId unset, which reads downstream as local;
  // the resolved owner names the direct SSH host. A paired runtime keeps its own transport.
  const sshHost = context.target.kind === 'environment' ? null : parseExecutionHostId(sourceHost)
  return sshHost?.kind === 'ssh' && !context.connectionId
    ? { ...context, connectionId: sshHost.targetId, sourceHostResolved: true }
    : { ...context, sourceHostResolved: true }
}
