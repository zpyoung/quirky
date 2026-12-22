import type { AppState } from '@/store/types'
import type { DashboardCardTerminalInput } from '../../../../shared/dashboard-snapshot'
import { toRuntimeExecutionHostId, toSshExecutionHostId } from '../../../../shared/execution-host'
import { parseAppSshPtyId } from '../../../../shared/ssh-pty-id'
import { getConnectionIdFromState } from '@/lib/connection-context'
import { getExecutionHostIdForWorktree } from '@/lib/worktree-runtime-owner'
import { resolveTerminalInputHostPlatform } from '@/components/terminal-pane/terminal-input-host-platform'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/runtime-terminal-stream'
import { resolveProtectedMultilinePasteOptionsForAgentEvidence } from '@/components/terminal-pane/terminal-agent-paste-bracketing'

/** Store slices the pane's own input helpers read. */
export type DashboardCardTerminalInputState = Pick<
  AppState,
  | 'repos'
  | 'worktreesByRepo'
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'settings'
  | 'sshConnectionStates'
  | 'sshStateByEnvironment'
  | 'runtimeStatusByEnvironmentId'
  | 'restoredRuntimeHostIdByWorkspaceSessionKey'
  | 'runtimeEnvironments'
  | 'runtimeEnvironmentCatalogHydrated'
  | 'removedRuntimeEnvironmentIds'
  | 'paneForegroundAgentByPaneKey'
  | 'agentStatusByPaneKey'
>

const EMPTY_RECORD = {} as Record<string, never>

/** Why: the snapshot builder must never throw on a partially hydrated store —
 *  a missing slice degrades one card to client-OS defaults, not a blank board. */
function withHydratedSlices(
  state: Partial<DashboardCardTerminalInputState>
): DashboardCardTerminalInputState {
  return {
    repos: state.repos ?? [],
    worktreesByRepo: state.worktreesByRepo ?? EMPTY_RECORD,
    detectedWorktreesByRepo: state.detectedWorktreesByRepo ?? EMPTY_RECORD,
    folderWorkspaces: state.folderWorkspaces ?? [],
    projectGroups: state.projectGroups ?? [],
    settings: state.settings ?? null,
    sshConnectionStates: state.sshConnectionStates ?? new Map(),
    sshStateByEnvironment: state.sshStateByEnvironment ?? new Map(),
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId ?? new Map(),
    restoredRuntimeHostIdByWorkspaceSessionKey:
      state.restoredRuntimeHostIdByWorkspaceSessionKey ?? EMPTY_RECORD,
    runtimeEnvironments: state.runtimeEnvironments ?? [],
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated ?? false,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds ?? new Set(),
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey ?? EMPTY_RECORD,
    agentStatusByPaneKey: state.agentStatusByPaneKey ?? EMPTY_RECORD
  }
}

/**
 * Resolve the host-dependent input facts a card's preview terminal needs to
 * encode keys like the agent's own pane. Store-derived only — the board holds no
 * live PtyTransport, so the shared pane helpers run their fallback path, the
 * same one a pane itself uses before its transport attaches.
 */
export function resolveDashboardCardTerminalInput(
  partialState: Partial<DashboardCardTerminalInputState>,
  args: {
    ptyId: string
    worktreeId: string
    paneKey: string
    clientPlatform: NodeJS.Platform
  }
): DashboardCardTerminalInput {
  const state = withHydratedSlices(partialState)
  const sshPty = parseAppSshPtyId(args.ptyId)
  const runtimeEnvironmentId = getRemoteRuntimePtyEnvironmentId(args.ptyId)
  const connectionId =
    sshPty?.connectionId ??
    (runtimeEnvironmentId ? null : getConnectionIdFromState(state, args.worktreeId))
  const executionHostId = sshPty
    ? toSshExecutionHostId(sshPty.connectionId)
    : runtimeEnvironmentId
      ? toRuntimeExecutionHostId(runtimeEnvironmentId)
      : getExecutionHostIdForWorktree(state, args.worktreeId)
  const hostPlatform = resolveTerminalInputHostPlatform({
    clientPlatform: args.clientPlatform,
    state,
    worktreeId: args.worktreeId,
    transport: {
      getConnectionId: () => connectionId,
      getPtyId: () => args.ptyId,
      getExecutionHostId: () => executionHostId,
      // Why: gated exactly like the pane transport's own accessor, so a local pty
      // stays on the client platform after its worktree's selected host changes.
      getLocalSessionMetadata: () => (connectionId ? null : {})
    }
  })
  const protectedPaste = resolveProtectedMultilinePasteOptionsForAgentEvidence({
    foregroundAgent: state.paneForegroundAgentByPaneKey[args.paneKey]?.agent,
    entry: state.agentStatusByPaneKey[args.paneKey]
  })
  return {
    hostPlatform,
    ...(protectedPaste?.forceBracketedPasteForMultiline
      ? { forceBracketedMultilineTextPaste: true as const }
      : {})
  }
}
