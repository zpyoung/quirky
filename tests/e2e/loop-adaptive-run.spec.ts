/**
 * One adaptive loop from its first suggestion to its result: a suggested goal is edited and
 * started, an iteration opens with its evidence, advice and decision, the timeline opens, the cost
 * cap stops the loop until a person raises it, and the CLI reads the same numbers as the app.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import type { LoopBudgetReport } from '../../src/shared/fork-loops/loop-budget-report'
import { quirkyCliResult, runCompiledQuirkyCli } from './helpers/compiled-quirky-cli'
import {
  captureThemes,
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

const SUGGESTED_CHECK = 'test -s score.txt'
const EDITED_CHECK = 'test "$(cat score.txt)" = 2'

// the edited check passes in the second iteration; each iteration costs more than the first cap
const agent = createMeasuredLoopAgent(
  [{ 'score.txt': '1' }, { 'score.txt': '2' }],
  {},
  {
    costsUsd: [0.6, 0.6],
    answers: {
      draft: [
        {
          goal: 'complete',
          checks: [{ label: 'Score is written', command: SUGGESTED_CHECK }],
          limits: { maxIterations: 20 }
        }
      ]
    }
  }
)
test.use({
  quirkyAppExtraEnv: { PATH: agent.searchPath },
  seededRepoPath: provideOwnTestRepository
})
test.afterAll(() => agent.remove())

test('a suggested goal runs into its cost cap, and a person raises it', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  test.setTimeout(600_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await setFakeLoopAgent(page, agent)
  // a cost cap needs a cost, and Quirky reads Claude's usage only once a person allows it
  await page.evaluate(() => window.api.claudeUsage.setEnabled({ enabled: true }))
  const dialog = await openLoopSetup(page, worktreeId)
  await press(dialog.getByRole('radio', { name: 'Adaptive' }), 'Space')
  await enterPrompt(dialog, 'Raise the score to 2')

  await test.step('a suggestion shows its command and applies nothing until it is used', async () => {
    const checks = dialog.getByLabel('Required checks', { exact: true })
    await press(dialog.getByRole('button', { name: 'Suggest from prompt' }), 'Enter')
    const suggestion = dialog.getByRole('region', { name: 'Suggested settings' })
    await expect(suggestion.getByText(SUGGESTED_CHECK, { exact: true })).toBeVisible({
      timeout: 60_000
    })
    await expect(
      suggestion.getByText('This command will run in the workspace.').first()
    ).toBeVisible()
    await expect(checks).toHaveValue('')
    await suggestion.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-run-suggestion')
    await press(suggestion.getByRole('button', { name: 'Use these settings' }), 'Enter')
    // the form starts with a limit of 10, which a suggestion never raises
    await expect(
      dialog.getByText('Filled in the empty fields. Kept what you had set: maximum iterations.')
    ).toBeVisible()
    await expect(checks).toHaveValue(SUGGESTED_CHECK)
    await checks.fill(EDITED_CHECK)
    await press(dialog.getByRole('button', { name: 'Advanced' }), 'Enter')
    await dialog.getByLabel('Maximum cost (USD)', { exact: true }).fill('0.5')
  })

  const rail = await startLoopFromSetup(page, dialog, worktreeId)
  const allowance = rail.getByRole('region', { name: 'Allowance', exact: true })

  await test.step('the cost cap stops the loop after the first iteration', async () => {
    await expect(rail.getByText('Cost cap reached').first()).toBeVisible({ timeout: 240_000 })
    expect(await shownLoop(page, worktreeId)).toMatchObject({
      state: 'paused',
      pauseReason: 'cap-cost',
      iterationsCompleted: 1,
      config: { caps: { maxIterations: 10, maxCostUsd: 0.5 } }
    })
  })

  await test.step('the timeline opens and says what was measured and what came next', async () => {
    await press(rail.getByRole('button', { name: 'Attempts', exact: true }), 'Enter')
    await expect(rail.getByText('Then: Paused. Cost cap reached')).toBeVisible({ timeout: 30_000 })
    const measured = rail.getByText(/^Quirky measured: .*Fail/)
    await expect(measured).toBeVisible()
    await measured.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-run-timeline')
  })

  await test.step('the iteration opens with its evidence, advice and decision', async () => {
    await press(rail.getByRole('button', { name: 'Show the evidence of iteration 1' }), 'Enter')
    const iteration = rail.getByRole('region', { name: 'Iteration 1', exact: true })
    const evidence = iteration.getByRole('region', { name: 'Evidence', exact: true })
    await expect(evidence.getByText(/: Fail/)).toBeVisible({ timeout: 30_000 })
    await expect(
      evidence.getByText(
        "Don't start another attempt. The allowance has no room for another attempt."
      )
    ).toBeVisible()
    await expect(evidence.getByText('Paused at a limit')).toBeVisible()
    await expect(evidence.getByText('Not recorded')).toHaveCount(0)
    await evidence.getByText('Paused at a limit').scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-run-iteration')
    await press(iteration.getByRole('button', { name: 'Back' }), 'Enter')
  })

  await test.step('a person raises the cap, and the loop finishes', async () => {
    await press(rail.getByRole('button', { name: 'Edit', exact: true }), 'Enter')
    await press(rail.getByRole('button', { name: 'Advanced', exact: true }), 'Enter')
    const cap = rail.getByLabel('Maximum cost (USD)', { exact: true })
    await expect(cap).toHaveValue('0.5')
    await cap.fill('5')
    await press(rail.getByRole('button', { name: 'Save', exact: true }), 'Enter')
    await expect(cap).toBeHidden({ timeout: 30_000 })
    await press(rail.getByRole('button', { name: 'Resume', exact: true }), 'Enter')
    await railOnceLoopIs(page, worktreeId, 'completed')
    await expect(rail.getByText('Verified complete').first()).toBeVisible()
  })

  await test.step('the ledger shows the refusal and the raise', async () => {
    await expect(allowance.getByText('$3.80 left')).toBeVisible({ timeout: 30_000 })
    await press(allowance.getByRole('button', { name: 'Spending history' }), 'Enter')
    await expect(allowance.getByText('Agent work, iteration 2')).toBeVisible({ timeout: 30_000 })
    await expect(allowance.getByText('About $0.60')).toHaveCount(2)
    const changes = allowance.getByRole('list', { name: 'Limit changes' })
    await expect(
      changes.getByText('Refused: The next attempt · Cost cap reached (the host)')
    ).toBeVisible()
    await expect(
      changes.getByText('raised the cost limit from $0.50 to $5.00 (this app)')
    ).toBeVisible()
    await changes.scrollIntoViewIfNeeded()
    await captureThemes(page, testInfo, 'loop-run-ledger')
  })

  await test.step('the CLI reads the same numbers', async () => {
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const loop = await shownLoop(page, worktreeId)
    const report = await quirkyCliResult<LoopBudgetReport>(userDataDir, ['loop', 'budget', loop.id])
    expect(report.summary).toEqual(loop.budget)
    expect(report.summary.costMicros).toMatchObject({
      spent: 1_200_000,
      limit: 5_000_000,
      remaining: 3_800_000
    })
    const text = await runCompiledQuirkyCli(userDataDir, ['loop', 'budget', loop.id])
    expect(text.stdout).toContain('Cost: $1.20 of $5.00  remaining: $3.80')
    expect(text.stdout).toContain('granted  raised the cost limit from $0.50 to $5.00')
  })
})
