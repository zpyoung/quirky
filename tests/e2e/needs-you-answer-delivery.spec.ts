import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { buildIssuePilot } from './helpers/issue-plugin-build'
import { expect } from './helpers/quirky-app'
import { linkPilot } from './helpers/run-history-pilot'
import { test } from './helpers/structured-claude-stub'
import { installTerminalClaudeStub } from './helpers/terminal-claude-stub'

const projectKey = 'folder:needs-you-delivery'
const pipelines = 'quirky.pipelines'
const workstreams = 'quirky.workstreams'
const workstreamName = 'Goal for the week'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [pipelines]: [projectKey],
      [workstreams]: [projectKey]
    })
  }
})

const workstreamState = z.object({
  value: z.object({
    liaisonSessionId: z.string().nullable(),
    decisions: z.array(z.object({ id: z.string(), state: z.string() }))
  })
})

test('a stage question says the liaison has it, then shows beside its one card once it is yours', async ({
  quirkyPage: page,
  electronApp,
  claudeStub,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(300000)
  const base = await mkdtemp(join(tmpdir(), 'needs-you-delivery-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    (await installTerminalClaudeStub(claudeStub)).command
  )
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
  const openPanel = (pluginKey: string, panelId: string) =>
    electronApp.evaluate(
      ({ BrowserWindow }, panel) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', panel)
      },
      { pluginKey, panelId }
    )
  const workstreamsFrame = page.frameLocator('iframe[title="Workstreams"]')
  const openWorkstream = async () => {
    await openPanel(workstreams, 'workstreams')
    const row = workstreamsFrame.getByRole('button', { name: /^Goal for the week/ })
    await expect(row).toBeVisible({ timeout: 30000 })
    await row.dispatchEvent('click')
  }
  const pipelinesFrame = page.frameLocator('iframe[title="Pipelines"]')
  const waitLine = pipelinesFrame.locator('.run-wait')
  const showRun = async () => {
    await pipelinesFrame.getByRole('tab', { name: 'Run History' }).dispatchEvent('click')
    await pipelinesFrame.getByRole('button', { name: /^Feature · running/ }).dispatchEvent('click')
  }

  const created = z.object({ ok: z.literal(true), value: z.object({ id: z.string() }) }).parse(
    await call(workstreams, 'workstreams_create', {
      name: workstreamName,
      goal: 'Let me write one goal for the week and show it at the top of every day.',
      launchOrchestrator: false,
      liaisonEnabled: false
    })
  ).value
  const show = async () =>
    workstreamState.parse(await call(workstreams, 'workstreams_show', { id: created.id })).value

  const cdp = await page.context().newCDPSession(page)
  const captureThemes = async (name: string) => {
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      await expect
        .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
        .toBe(theme === 'dark')
      // a theme change reloads the panel, which closes the opened run
      await expect(pipelinesFrame.locator('html')).toHaveClass(theme)
      await expect(async () => {
        await showRun()
        await expect(waitLine).toBeVisible({ timeout: 3000 })
      }).toPass({ timeout: 30000 })
      await waitLine.scrollIntoViewIfNeeded()
      await pipelinesFrame.locator('main').evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          })
      )
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(directory, `${name}-${theme}.png`), Buffer.from(data, 'base64'))
    }
  }

  try {
    // a liaison can only answer once it has a session and a standing rule to cite
    await openWorkstream()
    await workstreamsFrame
      .getByRole('button', { name: 'Liaison disabled', exact: true })
      .dispatchEvent('click')
    await expect
      .poll(async () => (await show()).liaisonSessionId, { timeout: 60000 })
      .not.toBeNull()
    await call(workstreams, 'workstreams_rule_add', {
      id: created.id,
      text: 'Approve discovery when the scope fits one week.'
    })

    const { runId } = z
      .object({ ok: z.literal(true), value: z.object({ runId: z.string() }) })
      .parse(
        await call(pipelines, 'runs_apply', {
          operationId: 'delivery-feature',
          scopeId: created.id,
          pipelineId: 'feature'
        })
      ).value
    const advance = () => call(pipelines, 'stage_advance', { runId, stageId: 'discovery' })
    await advance()
    await advance()
    await expect
      .poll(async () => (await show()).decisions.map((decision) => decision.state))
      .toEqual(['awaiting-liaison'])
    const decisionId = (await show()).decisions[0]?.id

    await openPanel(pipelines, 'pipelines')
    await showRun()
    await expect(waitLine).toContainText(/Waiting for the liaison\. Goes to you at \d/)
    await expect(waitLine).toContainText(`Decision ${decisionId}`)
    await captureThemes('pipeline-waiting-for-liaison')

    await openWorkstream()
    await workstreamsFrame
      .getByRole('button', { name: 'Liaison enabled', exact: true })
      .dispatchEvent('click')
    await openPanel(pipelines, 'pipelines')
    await page.locator('[data-rail-tool="needs-you"]').click()
    const card = page
      .getByTestId('needs-you-panel')
      .locator('[data-needs-you-row]')
      .filter({ hasText: 'Discovery is waiting for your approval' })
    // the next Workstreams job tick moves the question to you
    await expect(card).toHaveCount(1, { timeout: 135000 })
    await advance()
    await expect(async () => {
      await showRun()
      await expect(waitLine).toContainText('Sent to you in Needs you.', { timeout: 3000 })
    }).toPass({ timeout: 30000 })
    await expect(waitLine).toContainText(`Decision ${decisionId}`)
    await expect(card).toHaveCount(1)
    await captureThemes('needs-you-one-pipeline-decision')
    await call(pipelines, 'runs_stop', { runId })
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
    await cdp.detach()
  }
})
