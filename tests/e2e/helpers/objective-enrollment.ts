import type { Page } from '@stablyai/playwright-test'

/** Enrolls an enforced objective on the seeded worktree and opens it. Every capability is gated. */
export async function openEnforcedObjective(
  page: Page,
  worktreeId: string,
  objectiveText: string
): Promise<void> {
  await page.evaluate(
    async ({ worktreeId, objectiveText }) => {
      const store = window.__store!
      const worktree = Object.values(store.getState().worktreesByRepo)
        .flat()
        .find((entry) => entry.id === worktreeId)
      if (!worktree) {
        throw new Error('Expected the seeded worktree')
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
    },
    { worktreeId, objectiveText }
  )
}
