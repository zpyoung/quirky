import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { smallCase } from '../../plugins/evaluations/src/contracts/dataset-fixture'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { expect, test } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'

const projectKey = 'folder:evaluations-proof'
const evaluations = 'quirky.evaluations'
const pipelines = 'quirky.pipelines'
const workstreams = 'quirky.workstreams'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [evaluations]: [projectKey],
      [pipelines]: [projectKey],
      [workstreams]: [projectKey]
    })
  }
})

async function installPacked(page: Page, path: string, hash: string) {
  await page.evaluate(
    async ({ path, hash }) => {
      const { manage } = window.api.plugins
      if (!manage) {
        throw new Error('Missing plugin management')
      }
      const source = { kind: 'folder' as const, path }
      const preview = await manage({ action: 'preview', source })
      await manage({
        action: 'apply',
        pluginKey: preview.pluginKey,
        source,
        hash,
        expectedGeneration: preview.generation
      })
    },
    { path, hash }
  )
}

const listed = (page: Page, pluginKey: string) =>
  page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey),
    pluginKey
  )

async function approve(page: Page, pluginKey: string) {
  const plugin = await listed(page, pluginKey)
  if (!plugin?.consentFingerprint) {
    throw new Error(`Missing plugin: ${pluginKey}`)
  }
  await page.evaluate(
    ({ pluginKey, reviewedFingerprint }) =>
      window.api.plugins.consent({ pluginKey, reviewedFingerprint, decision: 'approve' }),
    { pluginKey, reviewedFingerprint: plugin.consentFingerprint }
  )
}

test('the packed Evaluations plugin shows real runs, and pipelines run the same with it disabled', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240000)
  const base = await mkdtemp(join(tmpdir(), 'evaluations-proof-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  for (const name of ['workstreams', 'pipelines'] as const) {
    await linkPilot(page, (await buildIssuePilot(base, name)).root)
    await approve(page, `quirky.${name}`)
  }
  const { root, build } = await buildIssuePilot(base, 'evaluations')
  await installPacked(page, root, build.hash)
  await approve(page, evaluations)

  const call = (pluginKey: string, name: string, input: Record<string, unknown>) =>
    page.evaluate(
      ({ pluginKey, name, input, projectKey }) =>
        window.api.plugins.invokeCommand({
          pluginKey,
          commandId: 'tools.dispatch',
          args: { method: 'call', projectKey, name, input }
        }),
      { pluginKey, name, input, projectKey }
    )
  const createScope = async (name: string) =>
    z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) }).parse(
      await call(workstreams, 'workstreams_create', {
        name,
        goal: 'Exercise an ordinary pipeline run.',
        launchOrchestrator: false,
        liaisonEnabled: false
      })
    ).value.id
  const start = async (scopeId: string) =>
    z.object({ ok: z.literal(true), value: z.object({ runId: z.string() }) }).parse(
      await call(pipelines, 'runs_apply', {
        operationId: `start-${scopeId}`,
        scopeId,
        pipelineId: 'feature'
      })
    ).value.runId
  const runStatus = async (runId: string) =>
    z
      .object({ value: z.object({ run: z.object({ status: z.string() }) }) })
      .parse(await call(pipelines, 'runs_get', { runId })).value.run.status

  const stopped = await start(await createScope('Stopped run'))
  await call(pipelines, 'runs_stop', { runId: stopped })
  const running = await start(await createScope('Running run'))

  const openPanel = () =>
    electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
        pluginKey,
        panelId: 'overview'
      })
    }, evaluations)
  const setEnabled = (enabled: boolean) =>
    page.evaluate(
      ({ pluginKey, enabled }) => window.api.plugins.setEnabled({ pluginKey, enabled }),
      { pluginKey: evaluations, enabled }
    )
  await openPanel()
  const frame = page.frameLocator('iframe[title="Evaluations"]')
  const runs = frame.getByRole('region', { name: 'Observed runs' }).locator('tbody tr')
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await frame.locator('main').evaluate(async () => {
      await document.fonts.ready
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer)
            resolve()
          })
        )
      })
    })
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    // a hidden window can still hold the previous frame, so the first capture is discarded.
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  }
  try {
    await expect(frame.getByText('Following Pipelines.')).toBeVisible({ timeout: 30000 })
    await expect(runs).toHaveCount(2, { timeout: 30000 })
    const execution = frame.getByRole('region', { name: 'Execution' })
    await expect(execution).toContainText('Completed: 0 · Running: 1 · Stopped: 1')
    await expect(execution).toContainText('doesn’t measure delivery quality')
    await expect(frame.getByRole('region', { name: 'Runs by purpose' })).toContainText(
      'No purpose recorded2'
    )
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await capture(`evaluations-overview-${theme}`)
    }

    await frame.getByLabel('Status', { exact: true }).selectOption('stopped')
    await expect(runs).toHaveCount(1)
    await frame
      .getByRole('button', { name: `Open Feature run ${stopped}`, exact: true })
      .dispatchEvent('click')
    await expect(frame.getByRole('heading', { name: 'Feature', exact: true })).toBeVisible()
    await expect(frame.getByRole('region', { name: 'Original run' })).toContainText(stopped)
    await expect(frame.getByRole('region', { name: 'Discovery', exact: true })).toBeVisible()
    await capture('evaluations-run')

    const press = (name: string) =>
      frame.getByRole('button', { name, exact: true }).dispatchEvent('click')
    // the app rebuilds the panel for a new theme, and a rebuilt panel opens on its Overview.
    const captureThemes = async (name: string, reopen: () => Promise<void>) => {
      for (const theme of ['light', 'dark'] as const) {
        await frame.locator('main').evaluate((main) => main.setAttribute('data-replaced', ''))
        await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
        await expect(frame.locator('main[data-replaced]')).toHaveCount(0)
        await expect(frame.getByText('Following Pipelines.')).toBeVisible({ timeout: 30000 })
        await reopen()
        await capture(`${name}-${theme}`)
      }
    }
    await press('Outcomes')
    await press('Start following outcomes')
    await expect(frame.getByRole('region', { name: 'Success rule' })).toContainText(
      'Outcomes are being followed.'
    )
    const unlinked = frame
      .getByRole('region', { name: 'Runs without an issue' })
      .locator('tbody tr')
    await expect(unlinked).toHaveCount(2, { timeout: 30000 })
    await frame.getByLabel('Why? Kept in the history').fill('The run was started for it by hand.')
    await frame.getByLabel('Issue ID for a run').fill('SHOP-1')
    await unlinked
      .filter({ hasText: stopped })
      .getByRole('button', { name: 'Link to the issue' })
      .dispatchEvent('click')
    const outcome = frame.getByRole('region', { name: 'Outcome', exact: true })
    await expect(outcome).toContainText('Unknown: no delivery seen')
    await frame.getByLabel('What did you see?').fill('Merged on GitHub.')
    await frame.getByLabel('Pull request address').fill('https://github.com/shop/app/pull/1')
    await frame.locator('#record-pr-state').selectOption('merged')
    await press('Link the pull request')
    await expect(outcome).toContainText('Pending: the window is still open')
    await expect(outcome).toContainText('A merge doesn’t show that a change was deployed')
    await capture('evaluations-issue-outcome')
    await press('Back to outcomes')
    const report = frame.getByRole('region', { name: 'Delivery outcomes' })
    await expect(report).toContainText('No confirmed success yet')
    await captureThemes('evaluations-outcomes', async () => {
      await press('Outcomes')
      await expect(report).toContainText('No confirmed success yet')
    })
    await press('Overview')
    await expect(report).toContainText('Failed: 0 · Pending: 1 · Unknown: 0')

    await press('Outcomes')
    await press('SHOP-1')
    await frame.getByLabel('What did you see?').fill('Orders are lost again.')
    await frame.getByLabel('Event', { exact: true }).selectOption('regression')
    await press('Record this')
    await expect(outcome).toContainText('Failed: caused a regression')
    await press('Back to outcomes')
    await press('See what checks and reviews caught')
    const caught = frame.getByRole('region', { name: 'What checks and reviews caught' })
    await expect(caught).toContainText('Undefined: no defect caught')
    await frame
      .getByRole('region', { name: 'Findings' })
      .getByRole('button', { name: 'Caused a regression', exact: true })
      .dispatchEvent('click')
    await frame.getByLabel('Why? Kept in the history').fill('Reproduced on the merged commit.')
    await frame.getByLabel('Decision', { exact: true }).selectOption('new-defect')
    await press('Save the decision')
    await expect(frame.getByRole('region', { name: 'History' }).first()).toContainText(
      'Reproduced on the merged commit.'
    )
    await capture('evaluations-checks-finding')
    await press('Back to checks and reviews')
    await expect(caught).toContainText('Caught by a check or reviewer: 0 · Only found later: 1')
    await captureThemes('evaluations-checks', async () => {
      await press('Outcomes')
      await press('See what checks and reviews caught')
      await expect(caught).toContainText('Caught by a check or reviewer: 0 · Only found later: 1')
    })

    await press('Datasets')
    await press('Add the built-in cases')
    const cases = frame.getByRole('region', { name: 'Cases' }).locator('tbody tr')
    await expect(cases).toHaveCount(6)
    const staleCompletion = cases.filter({ hasText: '#1012 stale completion' })
    const status = frame.locator('#status-line')
    for (const label of ['Faulty', 'Clean control']) {
      await staleCompletion.filter({ hasText: label }).getByRole('button').dispatchEvent('click')
      await expect(frame.getByRole('region', { name: 'Evaluators only' })).toBeVisible()
      await frame.getByLabel('What did you check, or why?').fill('Read the whole case.')
      await press('Run checks')
      const checks = frame.getByRole('region', { name: 'Checks' }).locator('tbody tr')
      await expect(status).toHaveText('Done.', { timeout: 60000 })
      await expect(checks.filter({ hasText: 'Passed' })).toHaveCount(label === 'Faulty' ? 4 : 3)
      if (label === 'Faulty') {
        await press('Hidden tests')
        await expect(frame.getByLabel('Hidden tests')).toContainText('replacement-untouched')
        await capture('evaluations-dataset-case')
      }
      await press('Admit')
      await expect(frame.getByRole('region', { name: 'History' })).toContainText('Admitted')
      await press('Back to datasets')
    }
    await frame.getByLabel('issue-1012-stale-completion').selectOption('holdout')
    await press('Freeze partitions')
    await expect(frame.getByRole('region', { name: 'Partitions' })).toContainText(
      'Exploratory only'
    )
    await expect(frame.getByRole('region', { name: 'Use for a release claim' })).toContainText(
      'Answers to holdout cases are published.'
    )
    await captureThemes('evaluations-datasets', async () => {
      await press('Datasets')
      await expect(cases).toHaveCount(6)
    })

    await frame.getByLabel('issue-1012-stale-completion').selectOption('development')
    await press('Freeze partitions')
    await expect(frame.getByRole('region', { name: 'Partitions' })).toContainText('Freeze 2')
    await press('Reviewers')
    await press('Add the sample comparison')
    await expect(frame.getByText('Approving starts 8 reviews')).toBeVisible()
    await capture('evaluations-reviewers-plan')
    await press('Approve and start')
    await expect(frame.getByText('Reviews ended: 8/8')).toBeVisible({ timeout: 60000 })
    await press('Decide about findings')
    await expect(frame.getByText('Left to decide: 1')).toBeVisible()
    await frame.getByLabel('Decision', { exact: true }).last().selectOption('false-alarm')
    await frame.getByLabel('What did you check, or why?').fill('Nothing runs in between.')
    await capture('evaluations-reviewers-decision')
    await press('Save decision')
    await expect(frame.getByText('Every finding is settled.')).toBeVisible()
    await press('Back to the comparison')
    const allCases = frame.getByRole('region', { name: 'All cases' }).locator('tbody tr')
    await expect(allCases.filter({ hasText: 'Clean controls with a false alarm' })).toContainText(
      '0/1 (0%)1/2 (50%)'
    )
    await expect(allCases.filter({ hasText: 'Completed reviews' })).toContainText('Out of time: 1')
    await expect(frame.getByRole('region', { name: 'Results' })).toContainText('Exploratory only')
    await captureThemes('evaluations-reviewers', async () => {
      await press('Reviewers')
      await frame.locator('[data-focus^="review:"]').dispatchEvent('click')
      await expect(allCases.filter({ hasText: 'Completed reviews' })).toContainText(
        'Out of time: 1'
      )
    })

    await press('Datasets')
    await expect(cases).toHaveCount(6)
    await frame.getByLabel('Import a case…').setInputFiles({
      name: 'private-case.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(smallCase('total', 'defect', 3)))
    })
    await expect(cases).toHaveCount(7)

    await setEnabled(false)
    await expect
      .poll(async () => (await listed(page, evaluations))?.status, { timeout: 15000 })
      .toBe('disabled')
    expect(await runStatus(running)).toBe('running')
    await call(pipelines, 'runs_stop', { runId: running })
    expect(await runStatus(running)).toBe('stopped')
    const later = await start(await createScope('Started while disabled'))
    expect(await runStatus(later)).toBe('running')
    expect(
      await call(pipelines, 'stage_advance', { runId: later, stageId: 'discovery' })
    ).toMatchObject({ value: { outcome: 'needs-approval' } })

    // Deleting the plugin's data takes the key of the private case with it.
    await page.evaluate(async (pluginKey) => {
      const { list, manage } = window.api.plugins
      const plugin = (await list()).find((entry) => entry.pluginKey === pluginKey)
      if (!manage || !plugin?.revision || !plugin.consentFingerprint) {
        throw new Error('Missing plugin')
      }
      await manage({
        action: 'purge',
        pluginKey,
        expectedGeneration: null,
        confirm: true,
        fingerprint: plugin.consentFingerprint,
        revision: plugin.revision
      })
    }, evaluations)
    await setEnabled(true)
    await openPanel()
    await expect(frame.getByText('Following Pipelines.')).toBeVisible({ timeout: 30000 })
    const lostKey = frame.getByRole('region', { name: 'Private cases can’t be read' })
    await captureThemes('evaluations-lost-key', async () => {
      await press('Datasets')
      await expect(lostKey).toBeVisible()
    })
    await press('Delete unreadable cases…')
    await capture('evaluations-lost-key-question')
    await press('Delete unreadable cases')
    await expect(cases).toHaveCount(6)
    await expect(lostKey).toHaveCount(0)
  } finally {
    for (const pluginKey of [evaluations, pipelines]) {
      const logs = await page.evaluate(
        (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
        pluginKey
      )
      await test.info().attach(`${pluginKey}-logs`, {
        body: JSON.stringify(logs, null, 2),
        contentType: 'application/json'
      })
    }
    await cdp.detach()
  }
})
