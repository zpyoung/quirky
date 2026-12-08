import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { rollupPhaseOfAgentStatus, type RollupAgentRow } from './workstream-rollup-port'

export function readAgentRows(runtime: QuirkyRuntimeService): RollupAgentRow[] {
  const now = Date.now()
  return (runtime.getAgentStatusSnapshotFn?.() ?? [])
    .filter((row) => !row.providerSessionOnly)
    .map((row) => ({
      paneKey: row.paneKey,
      workspaceId: row.worktreeId ?? runtime.getTerminalWorktreeIdForPaneKey(row.paneKey),
      phase: rollupPhaseOfAgentStatus(
        {
          state: row.state,
          updatedAt: row.receivedAt,
          evidenceObservedAt: row.evidenceObservedAt,
          restoredUnconfirmed: row.restoredUnconfirmed,
          ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
        },
        now
      )
    }))
}
