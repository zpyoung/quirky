import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import {
  openDatasetFixture,
  smallCase
} from '../../plugins/evaluations/src/contracts/dataset-fixture'
import { EvaluationsDb } from '../../plugins/evaluations/src/store/evaluations-db'
import {
  attachPluginLogs,
  EVALUATIONS as evaluations,
  installEvaluations,
  openEvaluations
} from './helpers/evaluations-pilot'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { approvePlugin, listedPlugin } from './helpers/plugin-approval'
import { expect, test } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'

const projectKey = 'folder:evaluations-proof'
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
    await approvePlugin(page, `quirky.${name}`)
  }
  await installEvaluations(page, base)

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

  const setEnabled = (enabled: boolean) =>
    page.evaluate(
      ({ pluginKey, enabled }) => window.api.plugins.setEnabled({ pluginKey, enabled }),
      { pluginKey: evaluations, enabled }
    )
  const panel = await openEvaluations(page, electronApp)
  const { frame, press, capture, captureThemes } = panel
  const runs = frame.getByRole('region', { name: 'Observed runs' }).locator('tbody tr')
  try {
    await expect(frame.getByText('Following Pipelines.')).toBeVisible({ timeout: 30000 })
    await expect(runs).toHaveCount(2, { timeout: 30000 })
    const execution = frame.getByRole('region', { name: 'Execution' })
    await expect(execution).toContainText('Completed: 0 · Running: 1 · Stopped: 1')
    await expect(execution).toContainText('doesn’t measure delivery quality')
    await expect(frame.getByRole('region', { name: 'Runs by purpose' })).toContainText(
      'No purpose recorded2'
    )
    const drift = frame.getByRole('region', { name: 'Behavior drift' })
    await drift.getByRole('button', { name: 'Check now' }).dispatchEvent('click')
    await expect(drift).toContainText('Code Intelligence can’t answer this here.')
    await drift.evaluate((section) => section.scrollIntoView())
    await capture('evaluations-drift-unanswered')
    await frame.locator('main').evaluate((main) => main.scrollIntoView())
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

    await press('Verified work')
    await press('Start reading work from chats')
    await expect(frame.getByRole('region', { name: 'Where this comes from' })).toContainText(
      'Last read completely:',
      { timeout: 30000 }
    )
    const work = frame.getByRole('region', { name: 'Tasks', exact: true }).locator('tbody tr')
    const runningWork = work.filter({ hasText: 'Unknown: still running' })
    await expect(work).toHaveCount(2)
    await expect(runningWork).toHaveCount(1)
    await expect(frame.getByRole('region', { name: 'Observed together' })).toContainText(
      'Not the result of an experiment.'
    )
    await captureThemes('evaluations-work', async () => {
      await press('Verified work')
      await expect(runningWork).toHaveCount(1)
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

    await setEnabled(false)
    await expect
      .poll(async () => (await listedPlugin(page, evaluations))?.status, { timeout: 15000 })
      .toBe('disabled')
    expect(await runStatus(running)).toBe('running')
    await call(pipelines, 'runs_stop', { runId: running })
    expect(await runStatus(running)).toBe('stopped')
    const later = await start(await createScope('Started while disabled'))
    expect(await runStatus(later)).toBe('running')
    expect(
      await call(pipelines, 'stage_advance', { runId: later, stageId: 'discovery' })
    ).toMatchObject({ value: { outcome: 'needs-approval' } })
    // While Evaluations is disabled it spends nothing: even a measured bind is refused.
    const whileDisabled = await page.evaluate(
      async ({ pluginKey, projectKey }) => {
        try {
          return await window.api.plugins.invokeCommand({
            pluginKey,
            commandId: 'experiments.act',
            args: {
              projectKey,
              action: 'approve-measured',
              experimentId: 'none',
              agent: 'claude',
              model: null,
              effort: null
            }
          })
        } catch (error) {
          return { error: String(error) }
        }
      },
      { pluginKey: evaluations, projectKey }
    )
    expect(JSON.stringify(whileDisabled).toLowerCase()).toMatch(
      /disabled|denied|error|problem|not.?enabled/
    )

    // A private case whose key this computer doesn't have.
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const database = (await readdir(userData, { recursive: true })).find(
      (path) => basename(path) === 'evaluations.db'
    )
    if (!database) {
      throw new Error('Expected the Evaluations database')
    }
    const db = new EvaluationsDb(dirname(join(userData, database)))
    try {
      const { cases: sealedCases } = await openDatasetFixture(db, projectKey)
      sealedCases.add(smallCase('total', 'defect', 3), { by: 'owner' })
    } finally {
      db.close()
    }
    await setEnabled(true)
    await panel.open()
    await expect(frame.getByText('Following Pipelines.')).toBeVisible({ timeout: 30000 })
    // Re-enabling restores the same stored surface: experiments read back as they were.
    await press('Experiments')
    await expect(frame.getByRole('heading', { name: 'Experiments' })).toBeVisible()
    await press('Overview')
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
      await attachPluginLogs(page, pluginKey)
    }
    await panel.close()
  }
})
