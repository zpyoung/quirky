import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { linkPilot } from './helpers/run-history-pilot'
import { expect, test } from './helpers/quirky-app'

const projectKey = 'folder:pipeline-approvals'
const pipelines = 'quirky.pipelines'
const workstreams = 'quirky.workstreams'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [pipelines]: [projectKey],
      [workstreams]: [projectKey]
    })
  }
})

test('one Discovery approval reaches its Feature run, and stopping removes stale approval cards without closing the workstream', async ({
  quirkyPage: page,
  electronApp,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(240000)
  const base = await mkdtemp(join(tmpdir(), 'pipeline-approvals-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  for (const name of ['workstreams', 'pipelines'] as const) {
    await linkPilot(page, (await buildIssuePilot(base, name)).root)
    await page.evaluate(async (pluginKey) => {
      const plugin = (await window.api.plugins.list()).find(
        (entry) => entry.pluginKey === pluginKey
      )
      if (!plugin?.consentFingerprint) {
        throw new Error(`Missing plugin: ${pluginKey}`)
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
    }, `quirky.${name}`)
  }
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
  const created = z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) }).parse(
    await call(workstreams, 'workstreams_create', {
      name: 'Goal for the week',
      goal: 'Let me write one goal for the week on the week page (workday-digest-web), and show it at the top of every day until that week ends. The digest service (workday-digest-service) stores it. Run the Feature pipeline on this. Merge both when the mac checks are green and another agent has reviewed them, service first, then restart my digest.',
      launchOrchestrator: false,
      liaisonEnabled: false
    })
  ).value
  const apply = async (operationId: string) =>
    z.object({ ok: z.literal(true), value: z.object({ runId: z.string() }) }).parse(
      await call(pipelines, 'runs_apply', {
        operationId,
        scopeId: created.id,
        pipelineId: 'feature'
      })
    ).value.runId
  const advance = (runId: string) =>
    call(pipelines, 'stage_advance', { runId, stageId: 'discovery' })
  const runId = await apply('goal-feature')
  await advance(runId)
  await advance(runId)
  await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
      pluginKey,
      panelId: 'workstreams'
    })
  }, workstreams)
  const frame = page.frameLocator('iframe[title="Workstreams"]')
  await expect(frame.getByRole('button', { name: /^Goal for the week/ })).toBeVisible({
    timeout: 30000
  })
  await frame.getByRole('button', { name: /^Goal for the week/ }).dispatchEvent('click')
  await page.locator('[data-rail-tool="needs-you"]').click()
  const card = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({ hasText: 'Discovery is waiting for your approval' })
  await expect(card).toHaveCount(1, { timeout: 15000 })
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  }
  try {
    const progress = frame.getByRole('region', { name: 'Work progress', exact: true })
    await frame.getByRole('button', { name: 'Refresh', exact: true }).dispatchEvent('click')
    await expect(progress).toContainText('Discovery is waiting for your approval')
    await capture('pipeline-one-discovery-approval')
    await card.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect
      .poll(
        async () =>
          z
            .object({
              value: z.object({ run: z.object({ currentStageId: z.string().nullable() }) })
            })
            .parse(await call(pipelines, 'runs_get', { runId })).value.run.currentStageId,
        { timeout: 135000, intervals: [1000, 2000] }
      )
      .toBe('tech-spec')
    await expect(card).toHaveCount(0)
    await frame.getByRole('button', { name: 'Refresh', exact: true }).dispatchEvent('click')
    await expect(progress).not.toContainText('Discovery is waiting for your approval')
    await capture('pipeline-discovery-approved')

    await call(pipelines, 'runs_stop', { runId })
    const stopped = await apply('goal-feature-again')
    await advance(stopped)
    await advance(stopped)
    await expect(card).toHaveCount(1, { timeout: 15000 })
    await call(pipelines, 'runs_stop', { runId: stopped })
    await expect(card).toHaveCount(0, { timeout: 15000 })
    await frame.getByRole('button', { name: 'Refresh', exact: true }).dispatchEvent('click')
    await expect(progress).not.toContainText('Discovery is waiting for your approval')
    await expect(frame.locator('[data-workstream-status]')).toContainText('Active')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await capture(`pipeline-stopped-no-stale-card-${theme}`)
    }
  } finally {
    for (const pluginKey of [workstreams, pipelines]) {
      const logs = await page.evaluate(
        (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
        pluginKey
      )
      await test.info().attach(`${pluginKey}-logs`, {
        body: JSON.stringify(logs, null, 2),
        contentType: 'application/json'
      })
    }
    await test.info().attach('workstream-after-approval', {
      body: JSON.stringify(await call(workstreams, 'workstreams_show', { id: created.id })),
      contentType: 'application/json'
    })
    await cdp.detach()
  }
})
