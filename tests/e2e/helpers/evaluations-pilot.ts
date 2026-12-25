// Installs the packed Evaluations plugin, opens its panel and takes pictures of it.
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildIssuePilot } from './issue-plugin-build'
import { expect, test } from './quirky-app'

export const EVALUATIONS = 'quirky.evaluations'

export const listedPlugin = (page: Page, pluginKey: string) =>
  page.evaluate(
    async (pluginKey) =>
      (await window.api.plugins.list()).find((entry) => entry.pluginKey === pluginKey),
    pluginKey
  )

export async function approvePlugin(page: Page, pluginKey: string) {
  const plugin = await listedPlugin(page, pluginKey)
  if (!plugin?.consentFingerprint) {
    throw new Error(`Missing plugin: ${pluginKey}`)
  }
  await page.evaluate(
    ({ pluginKey, reviewedFingerprint }) =>
      window.api.plugins.consent({ pluginKey, reviewedFingerprint, decision: 'approve' }),
    { pluginKey, reviewedFingerprint: plugin.consentFingerprint }
  )
}

/** Packs the plugin below `base`, then installs and approves that release. */
export async function installEvaluations(page: Page, base: string) {
  const { root, build } = await buildIssuePilot(base, 'evaluations')
  await page.evaluate(
    async ({ path, hash }) => {
      const settings = await window.api.settings.set({ pluginSystemEnabled: true })
      window.__store?.setState({ settings })
      await window.api.plugins.refresh()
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
    { path: root, hash: build.hash }
  )
  await approvePlugin(page, EVALUATIONS)
}

export async function attachPluginLogs(page: Page, pluginKey: string) {
  const logs = await page.evaluate(
    (pluginKey) => window.api.plugins.getLogs({ pluginKey }),
    pluginKey
  )
  await test.info().attach(`${pluginKey}-logs`, {
    body: JSON.stringify(logs, null, 2),
    contentType: 'application/json'
  })
}

export async function openEvaluations(page: Page, electronApp: ElectronApplication) {
  await electronApp.evaluate(({ BrowserWindow }, pluginKey) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('plugins:openPanel', {
      pluginKey,
      panelId: 'overview'
    })
  }, EVALUATIONS)
  const frame = page.frameLocator('iframe[title="Evaluations"]')
  // Pressed before its Overview is drawn, a section would be left again.
  const isReady = () =>
    expect(frame.getByRole('region', { name: 'Stored data' })).toBeVisible({ timeout: 30000 })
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

  return {
    frame,
    isReady,
    capture,
    press: (name: string) =>
      frame.getByRole('button', { name, exact: true }).dispatchEvent('click'),
    /** The app rebuilds the panel for a new theme, so call it only while the dark one is on. */
    captureThemes: async (name: string, reopen: () => Promise<void>) => {
      for (const theme of ['light', 'dark'] as const) {
        await frame.locator('main').evaluate((main) => main.setAttribute('data-replaced', ''))
        await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
        await expect(frame.locator('main[data-replaced]')).toHaveCount(0)
        await isReady()
        await reopen()
        await capture(`${name}-${theme}`)
      }
    },
    close: () => cdp.detach()
  }
}
