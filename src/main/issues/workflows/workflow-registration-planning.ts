import type { Store } from '../../persistence'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { getConfiguredBranchPrefix } from '../../ipc/worktree-branch-name'
import { getRepoDefaultBranchName } from '../../source-control/repo-default-branch'
import type { BotRuntime } from '../../bots/bot-runtime'
import type { PlanningPort } from './workflow-launch-ports'

const FALLBACK_BRANCH_PREFIX = 'quirky'

/**
 * What plan resolution and the branch guard ask the host: repo names and bases, the default
 * orchestrator, and whether a target workstream or bot still exists.
 */
export function createRuntimePlanning(
  runtime: QuirkyRuntimeService,
  store: Store,
  hosts: { bots: BotRuntime | null }
): PlanningPort {
  return {
    repoLabel: (repoId) => Promise.resolve(store.getRepo(repoId)?.displayName ?? null),

    async baseRefFor({ repoId, worktreeId }) {
      if (worktreeId) {
        try {
          const listed = await runtime.listManagedWorktrees(`id:${repoId}`)
          const base = listed.worktrees.find((worktree) => worktree.id === worktreeId)?.baseRef
          if (base) {
            return base
          }
        } catch {
          // the worktree may be gone; the repo default answers instead
        }
      }
      const repo = store.getRepo(repoId)
      if (!repo) {
        return null
      }
      const name = await getRepoDefaultBranchName(repo.path, repo.connectionId)
      return name ? `origin/${name}` : null
    },

    defaultOrchestrator() {
      const agent = store.getSettings().defaultTuiAgent
      return { agent: agent && agent !== 'blank' ? agent : null, model: null }
    },

    workstream() {
      return Promise.resolve(null)
    },

    bot(id) {
      const bot = hosts.bots?.store.getBot(id) ?? null
      return Promise.resolve(bot && bot.deletedAt === null ? { id: bot.id, name: bot.name } : null)
    },

    branchPrefix: () =>
      getConfiguredBranchPrefix(store.getSettings(), null) ?? FALLBACK_BRANCH_PREFIX
  }
}
