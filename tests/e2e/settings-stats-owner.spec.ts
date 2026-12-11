import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { z } from 'zod'
import { statsOwnerUsage, syntheticStatsWorkspaceLabel } from './fixtures/stats-owner-usage'
import { expect, test } from './helpers/quirky-app'

const offersSchema = z.array(
  z.object({
    name: z.string(),
    pairingCode: z.string(),
    address: z.literal('127.0.0.1'),
    port: z.number().int().positive()
  })
)

test.use({
  seedTestRepo: false,
  quirkyAppExtraEnv: { USER: 'quirky-e2e-no-agent-login' },
  trace: 'off'
})

test('reads Stats only from the paired owner selected in Settings', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  const browserWindow = await electronApp.browserWindow(page)
  expect(await browserWindow.evaluate((w) => w.isVisible())).toBe(false)
  const root = await mkdtemp(path.join(os.tmpdir(), 'quirky-settings-stats-e2e-'))
  const entry = path.join(root, 'stats-owner-runtime.cjs')
  try {
    await symlink(path.resolve('node_modules'), path.join(root, 'node_modules'))
    await build({
      entryPoints: ['tests/e2e/fixtures/stats-owner-runtime.ts'],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      packages: 'external',
      logLevel: 'silent'
    })
    const child = fork(entry, [root], {
      env: {
        HOME: root,
        XDG_CONFIG_HOME: root,
        XDG_DATA_HOME: root,
        TMPDIR: root,
        PATH: '/usr/bin:/bin'
      },
      execArgv: []
    })
    const exited = once(child, 'exit')
    try {
      const [payload] = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(20_000) }),
        exited.then(([code]) => {
          throw new Error(`Stats fixture exited before pairing (${code})`)
        })
      ])
      const offers = offersSchema.parse(payload)
      expect(offers.map(({ name }) => name)).toEqual(['Studio', 'Travel', 'Compatibility host'])
      console.log(
        'Stats listeners (OS-reported):',
        offers.map(({ name, address, port }) => `${name} ${address}:${port}`).join(', ')
      )

      const selected = await page.evaluate(async (pairings) => {
        const state = window.__store!.getState()
        const before = (await window.api.settings.get()).activeRuntimeEnvironmentId
        for (const { name, pairingCode } of pairings) {
          await window.api.runtimeEnvironments.addFromPairingCode({ name, pairingCode })
        }
        const saved = await window.api.runtimeEnvironments.list()
        const studio = saved.find(({ name }) => name === 'Studio')
        const travel = saved.find(({ name }) => name === 'Travel')
        if (!studio || !travel) {
          throw new Error('Stats fixture pairings did not persist')
        }
        state.setRuntimeEnvironments(saved)
        state.openSettingsPage()
        state.openSettingsTarget({
          pane: 'stats',
          repoId: null,
          hostScope: { kind: 'environment', environmentId: studio.id }
        })
        return { before, travel: travel.id }
      }, offers)

      const picker = page.getByRole('combobox', { name: 'Host', exact: true })
      const stats = page.locator('#stats')
      const usageHeading = stats.getByRole('heading', {
        name: 'Workspace token usage (last 30 days)'
      })
      const studioUsage = stats.getByText(statsOwnerUsage.Studio.label, { exact: true })
      const travelUsage = stats.getByText(statsOwnerUsage.Travel.label, { exact: true })
      const localProvider = stats.getByTestId('usage-provider-select')
      const usePicker = async (name: string) => {
        await picker.click()
        await page.getByRole('option', { name, exact: true }).click()
        await expect(picker).toContainText(name)
        await expect(localProvider).toHaveCount(0)
      }
      const screenshot = async (name: string) => {
        await stats.scrollIntoViewIfNeeded()
        // A visible locator can resolve before the hidden window has painted Settings.
        await page.evaluate(() => {
          const { promise, resolve } = Promise.withResolvers<void>()
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          return promise
        })
        const cdp = await page.context().newCDPSession(page)
        try {
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
          const file = testInfo.outputPath('appearance-screenshots', `settings-stats-${name}.png`)
          await mkdir(path.dirname(file), { recursive: true })
          await writeFile(file, Buffer.from(data, 'base64'))
        } finally {
          await cdp.detach()
        }
      }

      await expect(picker).toContainText('Studio')
      await expect(usageHeading).toBeVisible()
      await expect(studioUsage).toBeVisible()
      await expect(travelUsage).toHaveCount(0)
      await expect(localProvider).toHaveCount(0)
      await screenshot('studio')

      await usePicker('Travel')
      await expect(travelUsage).toBeVisible()
      await expect(studioUsage).toHaveCount(0)
      await expect(stats.getByText(syntheticStatsWorkspaceLabel)).toHaveCount(0)
      await screenshot('travel')

      await usePicker('Compatibility host')
      await expect(
        stats.getByText('Update Quirky on this host to view token analytics.')
      ).toBeVisible()
      await expect(usageHeading).toHaveCount(0)
      await expect(studioUsage).toHaveCount(0)
      await expect(travelUsage).toHaveCount(0)
      await screenshot('upgrade')

      await usePicker('Travel')
      await expect(travelUsage).toBeVisible()
      await page.evaluate(async (selector) => {
        await window.api.runtimeEnvironments.remove({ selector })
        window
          .__store!.getState()
          .setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
      }, selected.travel)
      await expect(stats.getByText(/This server is no longer saved/)).toBeVisible()
      await expect(picker).toContainText('(unavailable)')
      await expect(usageHeading).toHaveCount(0)
      await expect(localProvider).toHaveCount(0)
      expect(
        await page.evaluate(
          async () => (await window.api.settings.get()).activeRuntimeEnvironmentId
        )
      ).toEqual(selected.before)
      expect(await browserWindow.evaluate((w) => w.isVisible())).toBe(false)
      await screenshot('unavailable')
    } finally {
      if (child.connected) {
        child.disconnect()
      }
      const [exitCode] = await exited
      expect(exitCode).toBe(0)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
