import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator } from '@stablyai/playwright-test'
import { STALE_COMPLETION } from '../../plugins/evaluations/src/seeds/stale-completion'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { captureIssuePanel } from './helpers/issues-pilot'
import { approvePlugin } from './helpers/plugin-approval'
import { expect, test } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'

const evaluations = 'quirky.evaluations'
const FAMILY = 'issue-1012-stale-completion'
const ENVIRONMENT = 'macOS 26, Node.js 24'
const MODEL = 'Model 5'
const SAMPLE = 'Sample: four changes to a Bug fix setup'
const WORK = 'Review · Risk: High'

const setup = (id: string, name: string, words: string) => ({ id, name, setup: words })
const plan = {
  format: 'quirky.recorded-experiment',
  version: 1,
  name: 'Shorter prompt',
  purpose: 'search',
  scope: 'pipeline',
  intendedChange: 'Does a shorter prompt or a cheaper model fix as many bugs for less?',
  author: { kind: 'user', id: 'owner' },
  taskClass: 'review',
  risk: 'high',
  baseline: setup('current', 'Bug fix as it is', 'Run Bug fix as it is.'),
  candidates: [
    setup('short', 'Short prompt', 'Run Bug fix with the short prompt.'),
    setup('cheap', 'Cheaper model', 'Run Bug fix with the cheaper model.')
  ],
  sharedSettings: 'The same tools and effort.',
  metrics: [
    { id: 'hidden-tests-passed', role: 'primary', tolerance: 0.1 },
    { id: 'cost', role: 'guardrail', tolerance: 100_000 }
  ],
  constraints: ['check:replacement-untouched'],
  repetitions: 1,
  minimumEvidence: { units: 20, maximumOmittedShare: 0.1 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 1_800_000,
  environment: ENVIRONMENT,
  providers: MODEL,
  seed: 'evaluations-proof'
}

/** What an agent would leave in the folder. Only the cheaper model leaves the known defect. */
const ATTEMPTS = {
  'Bug fix as it is': { label: 'clean-control', cost: '0.90' },
  'Short prompt': { label: 'clean-control', cost: '0.60' },
  'Cheaper model': { label: 'defect', cost: '0.20' }
}

function solution(label: string) {
  const change = STALE_COMPLETION.find(({ facts }) => facts.label === label)?.participant.change
  const file = change?.kind === 'files' ? change.files[0] : undefined
  if (!file?.text) {
    throw new Error(`Expected a ${label} case with a changed file`)
  }
  return { path: file.path, text: file.text }
}

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [evaluations]: ['folder:evaluations-experiments']
    })
  }
})

test('compares two changes by hand, from a plan file to the trade-offs', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(420000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-experiments-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkPilot(page, (await buildIssuePilot(base, 'evaluations')).root)
  await approvePlugin(page, evaluations)
  await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
      pluginKey,
      panelId: 'overview'
    })
  }, evaluations)

  const frame = page.frameLocator('iframe[title="Evaluations"]')
  // a table can bear the name of the section around it
  const region = (name: string) => frame.getByRole('region', { name, exact: true }).first()
  const press = (name: string, options?: { timeout: number }) =>
    frame.getByRole('button', { name, exact: true }).dispatchEvent('click', undefined, options)
  const cdp = await page.context().newCDPSession(page)
  const capture = (name: string) => captureIssuePanel(page, cdp, `evaluations-${name}`, frame)
  /** Another theme rebuilds the frame at the list, so `path` holds the buttons that lead back. */
  const captureThemes = async (name: string, from: Locator, path: string[]) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await expect(async () => {
        await expect(frame.locator('html')).toHaveClass(theme, { timeout: 3000 })
        await press('Experiments', { timeout: 3000 })
        for (const step of path) {
          await press(step, { timeout: 3000 })
        }
        await from.evaluate((element) => element.scrollIntoView(), undefined, { timeout: 3000 })
        await capture(`${name}-${theme}`)
        await expect(from).toBeInViewport({ timeout: 1000 })
      }).toPass({ timeout: 60000 })
    }
  }

  try {
    await press('Datasets')
    await press('Add the built-in cases')
    const cases = region('Cases').locator('tbody tr')
    await expect(cases).toHaveCount(6)
    for (const label of ['Faulty', 'Clean control']) {
      await cases
        .filter({ hasText: FAMILY })
        .filter({ hasText: label })
        .getByRole('button')
        .dispatchEvent('click')
      await frame.getByLabel('What did you check, or why?').fill('Read the whole case.')
      await press('Run checks')
      await expect(frame.locator('#status-line')).toHaveText('Done.', { timeout: 60000 })
      await press('Admit')
      await expect(region('History')).toContainText('Admitted')
      await press('Back to datasets')
    }
    await frame.getByLabel(FAMILY).selectOption('development')
    await press('Freeze partitions')
    await expect(region('Partitions')).toContainText('Freeze 1')

    await press('Experiments')
    await expect(frame.getByText('No experiments yet.')).toBeVisible()
    await press('Try the sample')
    await expect(frame.getByText('Simulated sample. Not evidence.')).toBeVisible()
    await expect(region('Test first')).toContainText('Better than the baseline')
    await expect(region('Two agents')).toContainText('Not enough evidence')
    await captureThemes('experiment-sample', frame.getByRole('heading', { name: SAMPLE }), [SAMPLE])
    await press('Back to Experiments')

    await frame.locator('input[aria-label="New experiment…"]').setInputFiles({
      name: 'plan.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(plan))
    })
    await expect(region('Not approved yet')).toContainText('Attempts6')
    await captureThemes('experiment-plan', region('Not approved yet'), [plan.name])
    await press('Approve plan')
    await expect(frame.getByText('Waiting for 6 attempts')).toBeVisible()
    await press('Open folders')
    const attempts = frame.getByRole('region', { name: /^Attempt \d+: / })
    await expect(attempts).toHaveCount(6, { timeout: 60000 })
    await captureThemes('experiment-folders', attempts.first(), [plan.name, 'Show folders'])
    for (const [name, { label, cost }] of Object.entries(ATTEMPTS)) {
      const own = frame.getByRole('region', { name: new RegExp(`^Attempt \\d+: ${name}$`) })
      await expect(own).toHaveCount(2)
      for (const attempt of await own.all()) {
        const { path, text } = solution(label)
        const directory = await attempt.locator('.identifier').innerText()
        await writeFile(join(directory, path), text)
        await attempt.getByLabel('New session?').selectOption('yes')
        for (const [field, value] of [
          ['Minutes, if known', '4'],
          ['Cost in US dollars, if known', cost]
        ]) {
          await attempt.getByLabel(field).fill(value)
          await attempt.getByLabel(field).dispatchEvent('change')
        }
        for (const statement of [
          `It ran in: ${ENVIRONMENT}`,
          `It used: ${MODEL}`,
          'Done, take this result'
        ]) {
          await attempt.getByLabel(statement).dispatchEvent('click')
          await expect(attempt.getByLabel(statement)).toBeChecked()
        }
      }
    }
    await attempts.first().evaluate((element) => element.scrollIntoView())
    await capture('experiment-statement')
    await press('Take results')
    await expect(frame.getByText('Results taken: 6 of 6')).toBeVisible({ timeout: 60000 })
    // Quirky leaves time between two looks at an attempt, so this takes about half a minute.
    await expect(region('Results')).toBeVisible({ timeout: 120000 })
    await expect(region('Short prompt')).toContainText('Too few independent cases: 1/20.')
    await expect(region('Cheaper model')).toContainText('Breaks a condition it must meet')
    await captureThemes('experiment-results', region('Results'), [plan.name])
    await press('Trade-offs')
    const candidates = region('Trade-offs').locator('tbody tr')
    await expect(candidates).toHaveCount(3)
    await expect(candidates.filter({ hasText: 'Cheaper model' })).toContainText('Ruled out: ')
    await expect(region('Trade-offs')).toContainText('Development cases can’t choose a candidate.')
    // The list of all trade-offs has a region of the same name.
    const comparedHere = region('Trade-offs').filter({ hasText: 'Short prompt' })
    await captureThemes('trade-off', comparedHere, ['Trade-offs', WORK])
    await press('Short prompt')
    await expect(region('Results')).toContainText('$0.60')
    await captureThemes('trade-off-candidate', region('Results'), [
      'Trade-offs',
      WORK,
      'Short prompt'
    ])
    await press('Back to the trade-offs')
    await press('All trade-offs')
    const comparison = frame.getByRole('row').filter({ hasText: WORK })
    await expect(comparison).toContainText('0 of 2')
    await captureThemes('trade-offs', comparison, ['Trade-offs'])
    await press('Back to experiments')
    const finished = frame.getByRole('row').filter({ hasText: plan.name })
    await expect(finished).toContainText('Finished6/6')
    await captureThemes('experiments', finished, [])
  } finally {
    const logs = await page.evaluate(
      (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
      evaluations
    )
    await test.info().attach(`${evaluations}-logs`, {
      body: JSON.stringify(logs, null, 2),
      contentType: 'application/json'
    })
    await cdp.detach()
  }
})
