import { test, expect } from './helpers/quirky-app'
import { openEnforcedObjective } from './helpers/objective-enrollment'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { REQUIREMENT_FIXTURE_BRIEF } from '../../src/shared/fork-heimdall-objective/requirement-contract-fixtures'

test('an objective asks for approval of its requirements before it plans', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await openEnforcedObjective(page, worktreeId, REQUIREMENT_FIXTURE_BRIEF)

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
  await expect(requirements).toContainText('0 of 4 planned · 0 of 4 verified')
  await expect(requirements.getByText('Not verified')).toHaveCount(4)
  await requirements.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/objective-requirements-approved.png')
  })
})
