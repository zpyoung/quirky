import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FrameLocator, Page } from '@stablyai/playwright-test'
import { buildLiveRunProvider } from './helpers/live-run-provider'
import { expect, test } from './helpers/quirky-app'
import { buildPilot, linkPilot } from './helpers/run-history-pilot'

const history = 'lab.run-history'
const pipelines = 'quirky.pipelines'
const alpha = 'folder:alpha-history'
const beta = 'folder:beta-history'
const PANEL = 'iframe[title="Run History"]'

test.use({
  quirkyAppExtraEnv: {
    QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
      [history]: [alpha, beta],
      [pipelines]: [alpha, beta]
    })
  }
})

async function linkAndApprove(page: Page, root: string, pluginKey: string) {
  await linkPilot(page, root)
  await page.evaluate(async (pluginKey) => {
    const plugin = (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey)
    if (!plugin?.consentFingerprint) {
      throw new Error(`Missing plugin: ${pluginKey}`)
    }
    await window.api.plugins.consent({
      pluginKey,
      reviewedFingerprint: plugin.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
}

const adjust = (page: Page, change: { finished?: boolean; micros?: string }) =>
  page.evaluate(
    ({ pluginKey, args }) =>
      window.api.plugins.invokeCommand({ pluginKey, commandId: 'adjust', args }),
    { pluginKey: pipelines, args: { projectKey: alpha, ...change } }
  )

/** Opens the panel once for each place, beside each other, because a hidden panel stops following. */
async function openPanels(page: Page, count: number): Promise<FrameLocator[]> {
  await page.evaluate(
    async ({ pluginKey, count }) => {
      const panel = (await window.api.plugins.list())
        .find((entry) => entry.pluginKey === pluginKey)
        ?.panels.find(({ id }) => id === 'history')
      const state = window.__store?.getState()
      const worktreeId = state?.activeWorktreeId
      if (!panel || !state || !worktreeId) {
        throw new Error('Run History has nowhere to open')
      }
      let groupId: string | undefined = state.activeGroupIdByWorktree[worktreeId]
      for (let index = 0; index < count; index += 1) {
        if (index > 0 && groupId) {
          groupId = state.createEmptySplitGroup(worktreeId, groupId, 'right') ?? undefined
        }
        state.createUnifiedTab(worktreeId, 'plugin', {
          entityId: panel.tabKey,
          label: panel.title,
          activate: true,
          ...(groupId ? { targetGroupId: groupId } : {})
        })
      }
      state.setActiveTabType('plugin', worktreeId)
    },
    { pluginKey: history, count }
  )
  await expect(page.locator(PANEL)).toHaveCount(count, { timeout: 30_000 })
  return Array.from({ length: count }, (_, index) => page.locator(PANEL).nth(index).contentFrame())
}

async function capture(page: Page, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const directory = test.info().outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    // a hidden window can still hold the previous frame, so the first capture is discarded.
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(directory, `${name}.png`), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

async function attachLogs(page: Page) {
  for (const pluginKey of [history, pipelines]) {
    const logs = await page.evaluate(
      (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
      pluginKey
    )
    await test.info().attach(`${pluginKey}-logs`, {
      body: JSON.stringify(logs, null, 2),
      contentType: 'application/json'
    })
  }
}

test('shows a delayed cost and the delivery summary in two open Run History panels and leaves nothing behind on a project switch', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-live-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkAndApprove(page, await buildLiveRunProvider(base, true), pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const panels = await openPanels(page, 2)
  try {
    for (const panel of panels) {
      await expect(panel.locator('#live')).toHaveText('Live', { timeout: 30_000 })
      await expect(panel.locator('#stage-list')).toContainText('1.20')
      await expect(panel.locator('#delivery')).toContainText('In progress')
      await expect(panel.locator('#delivery')).toContainText('0 of 1 required checks passed')
    }

    await adjust(page, { finished: true })
    for (const panel of panels) {
      await expect(panel.locator('#live')).toHaveText('Archived · late costs still appear here')
      await expect(panel.locator('#runs')).toContainText('completed')
      const delivery = panel.locator('#delivery')
      await expect(delivery).toContainText('Completed, and every required check passed')
      await expect(delivery).toContainText('Build · tests-pass · passed · attempt 2')
      await expect(delivery).toContainText('tested c0ffee12')
    }
    // Nobody refreshes: the adjustment has to arrive by itself.
    await adjust(page, { micros: '4500000' })
    for (const panel of panels) {
      await expect(panel.locator('#stage-list')).toContainText('4.50')
      await expect(panel.locator('#runs')).toContainText('4.50')
      await expect(panel.locator('#delivery')).toContainText('4.50')
      await expect(panel.locator('main')).not.toContainText('1.20')
    }
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
      for (const panel of panels) {
        // A theme change reloads the frame.
        await expect(panel.locator('html')).toHaveCSS('color-scheme', theme, { timeout: 15_000 })
        await expect(panel.locator('#stage-list')).toContainText('4.50', { timeout: 15_000 })
      }
      await capture(page, `run-history-live-${theme}`)
    }

    const [first, second] = panels
    await first.getByLabel('Project or folder').selectOption(beta)
    await expect(first.locator('#run')).toContainText('run_beta', { timeout: 15_000 })
    await expect(first.locator('#live')).toHaveText('Live')
    await expect(first.locator('#delivery')).toContainText('In progress')
    await expect(first.locator('main')).not.toContainText('run_alpha')
    await expect(first.locator('main')).not.toContainText('4.50')
    await adjust(page, { micros: '5100000' })
    await expect(second.locator('#stage-list')).toContainText('5.10')
    await expect(first.locator('main')).not.toContainText('5.10')
    await capture(page, 'run-history-live-project-switch')
  } finally {
    await attachLogs(page)
  }
})

test('keeps the older reads when Pipelines has no live runs', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(180_000)
  const base = await mkdtemp(join(tmpdir(), 'run-history-older-'))
  registerPostElectronShutdownCleanup(() => rm(base, { recursive: true, force: true }))
  await linkAndApprove(page, await buildLiveRunProvider(base, false), pipelines)
  await linkAndApprove(page, (await buildPilot(base)).root, history)
  const [panel] = await openPanels(page, 1)
  try {
    await expect(panel.locator('#live')).toHaveText(
      'Live updates need a newer Pipelines plugin. Refresh to see changes.',
      { timeout: 30_000 }
    )
    await expect(panel.locator('#stage-list')).toContainText('1.20')
    await expect(panel.locator('#delivery')).toBeHidden()
    await adjust(page, { micros: '4500000' })
    await panel.getByRole('button', { name: 'Refresh' }).dispatchEvent('click')
    await expect(panel.locator('#stage-list')).toContainText('4.50')
    await capture(page, 'run-history-older-provider')
  } finally {
    await attachLogs(page)
  }
})
