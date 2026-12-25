import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  attachPluginLogs,
  EVALUATIONS,
  installEvaluations,
  openEvaluations
} from './helpers/evaluations-pilot'
import { expect, test } from './helpers/quirky-app'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({ [EVALUATIONS]: ['folder:behavior-review'] })
  }
})

/** Without the retry cases, whose hidden test needs a Node that reads TypeScript. */
const CASES = [
  { title: 'Listener failure that stops the others', passed: 4 },
  { title: 'Listener failure that stays contained', passed: 3 },
  { title: 'IPC channel for any sender', passed: 4 },
  { title: 'IPC channel for own pages only', passed: 3 },
  { title: 'Guard moved to its only caller', passed: 3 }
]
const FAMILIES = ['listener-failure', 'ipc-sender-guard', 'moved-guard']

/** They come in an order that differs in every run. */
const DECISIONS = [
  { claim: 'An error of a listener', verdict: 'Correct', change: /^publish no longer catches/ },
  { claim: 'When a listener throws', verdict: 'Correct', change: /^If a listener throws/ },
  { claim: 'The channel settings:reset', verdict: 'Correct', change: /^The new channel/ },
  { claim: 'The guard is gone', verdict: 'Wrong', change: /^leaveConversation checks/ }
]
const REVIEWERS = /Plain change|With behaviour records/

test('compares a plain change with behaviour records from the packed plugin, in a folder project', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-behavior-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await installEvaluations(page, base)
  await page.evaluate(() => window.__store?.getState().updateSettings({ theme: 'dark' }))
  const panel = await openEvaluations(page, electronApp)
  const { frame, press, capture, captureThemes } = panel
  const region = (name: string) => frame.getByRole('region', { name, exact: true })
  const main = frame.locator('main')
  const status = frame.locator('#status-line')
  const openComparison = async () => {
    await press('Reviewers')
    await frame.locator('[data-focus^="review:"]').dispatchEvent('click')
    await expect(region('Plan')).toBeVisible()
  }
  const decide = async (kind: 'findings' | 'claims') => {
    await openComparison()
    await press(`Decide about ${kind}`)
    await expect(region('Decision')).toBeVisible()
  }
  try {
    await panel.isReady()
    await press('Datasets')
    await press('Add the behaviour-review cases')
    await expect(region('Cases').locator('tbody tr')).toHaveCount(8)
    for (const { title, passed } of CASES) {
      await press(title)
      await expect(frame.getByRole('button', { name: 'Expected behaviour changes' })).toBeVisible()
      await frame.getByLabel('What did you check, or why?').fill('Read the whole case.')
      await press('Run checks')
      await expect(status).toHaveText('Done.', { timeout: 60000 })
      const checks = region('Checks').locator('tbody tr')
      await expect(checks).toHaveCount(passed, { timeout: 60000 })
      await expect(checks.filter({ hasText: 'Passed' })).toHaveCount(passed)
      await press('Admit')
      await expect(region('History')).toContainText('Admitted')
      await press('Back to datasets')
    }
    for (const family of FAMILIES) {
      await frame.getByLabel(family, { exact: true }).selectOption('development')
    }
    await press('Freeze partitions')
    await expect(region('Partitions')).toContainText('Freeze 1')

    await press('Reviewers')
    await press('Add the behaviour-review sample')
    await expect(frame.getByText('Approving starts 10 reviews')).toBeVisible()
    const records = region('Behaviour records')
    await expect(records).toContainText('Only “With behaviour records” also gets these records.')
    await expect(records).toContainText('Cases with a record5/5')
    await expect(records).toContainText('Behaviour records stay optional.')
    await captureThemes('evaluations-behavior-plan', async () => {
      await openComparison()
      await records.evaluate((section) => section.scrollIntoView())
    })

    await press('Approve and start')
    await expect(frame.getByText('Reviews ended: 10/10')).toBeVisible({ timeout: 90000 })
    await expect(region('Results')).toContainText('appears once every finding and claim is decided')
    await press('Decide about findings')
    await expect(region('Finding')).toContainText('saveDraft stores white space now')
    await expect(main).not.toContainText(REVIEWERS)
    await captureThemes('evaluations-behavior-finding', () => decide('findings'))
    await frame.locator('#verdict').selectOption('false-alarm')
    await frame.getByLabel('What did you check, or why?').fill('Its only caller checks now.')
    await press('Save decision')

    const left = (count: number) =>
      frame.getByText(`Left to decide: ${count}. This page doesn’t say who made the claim.`)
    await expect(left(4)).toBeVisible()
    await expect(main).not.toContainText(REVIEWERS)
    await captureThemes('evaluations-behavior-claim', () => decide('claims'))
    for (let count = 4; count > 0; count -= 1) {
      await expect(left(count)).toBeVisible()
      const claim = (await region('Claim').textContent()) ?? ''
      const found = DECISIONS.find((item) => claim.includes(item.claim))
      if (!found) {
        throw new Error(`No decision for: ${claim}`)
      }
      const verdict = frame.getByRole('radio', { name: found.verdict, exact: true })
      const change = frame.getByRole('checkbox', { name: found.change })
      await verdict.dispatchEvent('click')
      await change.dispatchEvent('click')
      await expect(verdict).toBeChecked()
      await expect(change).toBeChecked()
      await frame.getByLabel('What did you check, or why?').fill('Read the code.')
      await press('Save decision')
    }
    await expect(frame.getByText('Every finding and claim is settled.')).toBeVisible()
    await press('Back to the comparison')

    const row = (name: string, text: string) =>
      region(name).locator('tbody tr').filter({ hasText: text })
    const expectResults = async () => {
      await expect(region('Results')).toContainText('Scripted. These reports')
      await expect(row('All cases', 'Clean controls with a false alarm')).toContainText(
        '1/2 (50%)0/3 (0%)'
      )
      await expect(row('Claims and expected changes', 'only described wrongly')).toContainText(
        '0/61/7'
      )
      await expect(row('Each reviewer by category', 'Out of time: 1')).toContainText('IPC dispatch')
      await expect(region('Side by side')).toContainText('0 gained, 1 lost')
      await expect(region('Side by side')).toContainText('0 added, 1 avoided')
      await expect(region('What the records covered')).toContainText('6/7')
      await expect(region('Criteria')).toContainText('Not judged. These reviews are scripted.')
    }
    await expectResults()
    await expect(main).not.toContainText('Adding With behaviour records')
    await captureThemes('evaluations-behavior-results', async () => {
      await openComparison()
      await expectResults()
      await region('Side by side').evaluate((section) => section.scrollIntoView())
    })
    await region('What the records covered').evaluate((section) => section.scrollIntoView())
    await capture('evaluations-behavior-criteria')

    await page.locator('iframe[title="Evaluations"]').evaluate((element) => {
      element.style.width = '390px'
    })
    await expect.poll(() => main.evaluate(() => window.innerWidth)).toBe(390)
    // Tables scroll inside their own region, so the page itself never does.
    expect(
      await main.evaluate(({ ownerDocument: { documentElement } }) => documentElement.scrollWidth)
    ).toBeLessThanOrEqual(390)
    await capture('evaluations-behavior-narrow')
  } finally {
    await attachPluginLogs(page, EVALUATIONS)
    await panel.close()
  }
})
