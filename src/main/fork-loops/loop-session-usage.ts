import type { LoopEvidenceTools } from './loop-driver-types'
import { paneSessionId, usageProviderFor, type LoopUsageDeps } from './loop-usage'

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
        return usageProviderFor(agent) && !deps.isSshWorktree(worktreeId)
          ? paneSessionId(paneKey, worktreeId, deps)
          : null
      } catch {
        return null
      }
    },
    readSessionUsage: async (sessionId, worktreeId, agent) => {
      const provider = usageProviderFor(agent)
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
