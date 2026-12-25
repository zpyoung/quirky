import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { REQUIREMENT_FIXTURE_BRIEF } from '../../src/shared/fork-heimdall-objective/requirement-contract-fixtures'

test('an objective asks for approval of its requirements before it plans', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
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
    { worktreeId, objectiveText: REQUIREMENT_FIXTURE_BRIEF }
  )

  const escalations = page.getByRole('region', { name: 'Open escalations' })
  await expect(escalations).toContainText('Set exactly these requirements', { timeout: 30_000 })
  await expect(escalations).toContainText('EXP-4: Existing import behaviour remains unchanged.')
  const requirements = page.getByRole('region', { name: 'Requirements', exact: true })
  await expect(requirements).toContainText('Waiting for approval of the first requirements.')
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/objective-requirements-proposal.png')
  })

  const objective = await page.evaluate(() => {
    const { heimdallSelectedTarget, closeHeimdallPage } = window.__store!.getState()
    closeHeimdallPage()
    return heimdallSelectedTarget
  })
  await page.locator('[data-rail-tool="needs-you"]').click()
  const request = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row][data-item-kind="heimdall-approval"]')
  await request.getByRole('button', { name: 'Watcher approval requested', exact: true }).click()
  await expect(request).toContainText('EXP-4: Existing import behaviour remains unchanged.')
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/objective-requirements-needs-you.png')
  })
  await page.evaluate((target) => {
    const { openHeimdallPage, selectHeimdallWatcher } = window.__store!.getState()
    openHeimdallPage()
    selectHeimdallWatcher(target)
  }, objective)

  await escalations.getByRole('button', { name: 'Approve: Approve requirements' }).click()
  await expect(requirements).toContainText('Approved revision 1 · no plan yet', {
    timeout: 30_000
  })
  await requirements.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/objective-requirements-approved.png')
  })
})
