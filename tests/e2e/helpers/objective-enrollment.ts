import type { Page } from '@stablyai/playwright-test'
import type {} from '../../../src/preload/api-types'
import type { WatcherEnrollment } from '../../../src/shared/fork-heimdall/watcher-types'

/** Enrolls an enforced objective on a worktree and opens it. Every capability is gated. */
export function openEnforcedObjective(
  page: Page,
  worktreeId: string,
  objectiveText: string,
  existingPlan?: string
): Promise<WatcherEnrollment> {
  return page.evaluate(
    async ({ worktreeId, objectiveText, existingPlan }) => {
      const store = window.__store!
      const worktree = Object.values(store.getState().worktreesByRepo)
        .flat()
        .find((entry) => entry.id === worktreeId)
      if (!worktree) {
        throw new Error('Expected the worktree in the store')
      }
      const { entry } = await window.api.heimdall.enroll({
        kind: 'objective',
        repoId: worktree.repoId,
        worktreeId,
        capabilities: {
          plan: 'gated',
          implement: 'gated',
          review: 'gated',
          check: 'gated',
          land: 'gated'
        },
        budget: { wallClockActiveMs: 3_600_000, turns: 4 },
        kindPayload: {
          objectiveText,
          ...(existingPlan === undefined ? {} : { existingPlan }),
          tier: 'standard',
          landingBar: 'files-on-disk',
          maxConcurrency: 1,
          workspaceKind: 'git',
          writeTerritory: ['**'],
          roleAgents: {},
          sitterOverrides: {},
          requirements: { version: 1, mode: 'enforced' }
        }
      })
      store.getState().openHeimdallPage()
      store.getState().selectHeimdallWatcher({
        watcherId: entry.enrollment.watcherId,
        connectionId: null,
        pairingRevision: null
      })
      return entry.enrollment
    },
    { worktreeId, objectiveText, existingPlan }
  )
}
