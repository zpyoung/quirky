import type { TuiAgent } from '../../shared/tui-agent'
import type { LoopEvidenceTools } from './loop-driver-types'
import type { LoopUsageDeps, LoopUsageProvider } from './loop-usage'

function providerOf(agent: TuiAgent): LoopUsageProvider | null {
  return agent === 'claude' || agent === 'codex' ? agent : null
}

/**
 * Which provider session a pane runs, and what one session has used in all. Both answer null for
 * other agents and for SSH hosts, whose usage nobody scans.
 */
export function createLoopSessionUsage(
  deps: LoopUsageDeps
): Required<Pick<LoopEvidenceTools, 'readSession' | 'readSessionUsage'>> {
  return {
    readSession: (paneKey, worktreeId, agent) => {
      try {
        if (!providerOf(agent) || deps.isSshWorktree(worktreeId)) {
          return null
        }
        return (
          deps
            .getProviderSessionIdentities()
            .findLast(
              (entry) =>
                entry.paneKey === paneKey &&
                (entry.worktreeId === undefined || entry.worktreeId === worktreeId)
            )?.sessionId ?? null
        )
      } catch {
        return null
      }
    },
    readSessionUsage: async (sessionId, worktreeId, agent) => {
      const provider = providerOf(agent)
      if (!provider || deps.isSshWorktree(worktreeId)) {
        return null
      }
      try {
        return await deps.readSessionTotals({ provider, sessionId, worktreeId })
      } catch {
        return null
      }
    }
  }
}
