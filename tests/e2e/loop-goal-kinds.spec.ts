/**
 * The two goals with a number, started from the dialog: an Improve loop shows its readings until
 * it reaches its target, and a Maintain loop that measures a healthy number waits without starting
 * an iteration.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import {
  captureThemes,
  choose,
  enterPrompt,
  openLoopSetup,
  railOnceLoopIs,
  press,
  setFakeLoopAgent,
  shownLoop,
  startLoopFromSetup
} from './helpers/loop-setup-dialog'
import { createMeasuredLoopAgent } from './helpers/measured-loop-agent'
import { expect, test } from './helpers/quirky-app'
import { provideOwnTestRepository } from './helpers/seeded-test-repo'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

// 10 before the first iteration, which writes the file
const SCORE_COMMAND = 'cat score.txt 2>/dev/null || echo 10'

const agent = createMeasuredLoopAgent([{ 'score.txt': '20' }, { 'score.txt': '30' }])
test.use({
  quirkyAppExtraEnv: { PATH: agent.searchPath },
  seededRepoPath: provideOwnTestRepository
})
test.afterAll(() => agent.remove())

test('an Improve loop shows each reading and finishes at its target', async ({
  quirkyPage: page
}, testInfo) => {
  test.setTimeout(480_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await setFakeLoopAgent(page, agent)
  const dialog = await openLoopSetup(page, worktreeId)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await enterPrompt(dialog, 'Raise the score')
  await press(dialog.getByRole('radio', { name: 'Improve' }), 'Space')
  await dialog.getByLabel('Command that prints the number', { exact: true }).fill(SCORE_COMMAND)
  await dialog.getByLabel('Unit', { exact: true }).fill('points')
  await choose(dialog, 'Better when', 'Higher')
  await dialog.getByLabel('Smallest change that counts', { exact: true }).fill('5')
  await dialog.getByLabel('Target (optional)', { exact: true }).fill('30')
  await captureThemes(page, testInfo, 'loop-improve-setup')

  await startLoopFromSetup(page, dialog, worktreeId)
  const rail = await railOnceLoopIs(page, worktreeId, 'completed')
  await expect(rail.getByText('Verified complete').first()).toBeVisible()
  const readings = rail.getByRole('region', { name: 'Readings', exact: true })
  await expect(readings.getByRole('listitem')).toHaveText(
    [/#2.*Better.*30 points/, /#1.*Better.*20 points/],
    {
      timeout: 30_000
    }
  )
  await expect(
    rail.getByRole('region', { name: 'Goal', exact: true }).getByText('10 points')
  ).toBeVisible()
  await readings.scrollIntoViewIfNeeded()
  await captureThemes(page, testInfo, 'loop-improve-readings')
  expect(await shownLoop(page, worktreeId)).toMatchObject({
    state: 'completed',
    iterationsCompleted: 2,
    objective: {
      decision: { explanation: { baseline: { value: 10 }, best: { value: 30 } } }
    }
  })
})

test('a Maintain loop that measures a healthy number starts no iteration', async ({
  quirkyPage: page
}, testInfo) => {
  test.setTimeout(240_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await setFakeLoopAgent(page, agent)
  const dialog = await openLoopSetup(page, worktreeId)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await enterPrompt(dialog, 'Keep latency low')
  await press(dialog.getByRole('radio', { name: 'Maintain' }), 'Space')
  await dialog.getByLabel('Command that prints the number', { exact: true }).fill('echo 120')
  await dialog.getByLabel('Unit', { exact: true }).fill('ms')
  await dialog.getByLabel('Healthy to', { exact: true }).fill('200')
  await captureThemes(page, testInfo, 'loop-maintain-setup')

  const rail = await startLoopFromSetup(page, dialog, worktreeId)
  await expect(rail.getByText('Healthy, waiting')).toBeVisible({ timeout: 120_000 })
  const goal = rail.getByRole('region', { name: 'Goal', exact: true })
  await expect(goal.getByText('120 ms').first()).toBeVisible()
  await expect(rail.getByText('Quirky takes the next sample.')).toBeVisible()
  await expect(rail.getByText('No iterations finished yet')).toBeVisible()
  await captureThemes(page, testInfo, 'loop-maintain-healthy')
  const loop = await shownLoop(page, worktreeId)
  expect(loop.currentIteration).toBeUndefined()
  expect(loop).toMatchObject({
    state: 'running',
    iterationsCompleted: 0,
    objective: { decision: { explanation: { outcome: 'waiting' } } }
  })
})
