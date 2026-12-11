import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { launchPairedElectronClient } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import type { AppStore } from './helpers/runtime-types'

const pluginKey = 'quirky-samples.local-app-sample'

test('a paired desktop renders a host plugin and relays calls and pushes over its own session', async ({
  testRepoPath
}, testInfo) => {
  const fixture = await mkdtemp(join(tmpdir(), 'quirky-host-plugin-e2e-'))
  try {
    await cp(join(process.cwd(), 'examples', 'plugins', 'local-app-sample'), fixture, {
      recursive: true
    })
    const manifest = join(fixture, 'quirky-plugin.json')
    await writeFile(
      manifest,
      (await readFile(manifest, 'utf8')).replace('>=2026.1215.0', '>=2026.1201.0')
    )
    const host = await launchHeadlessPairedRuntimeHost({
      initialSettings: { pluginSystemEnabled: true, devPluginPaths: [fixture] }
    })
    try {
      const plugins =
        await host.client.call<{ pluginKey: string; consentFingerprint: string | null }[]>(
          'plugins.list'
        )
      const reviewedFingerprint = plugins.result.find(
        (plugin) => plugin.pluginKey === pluginKey
      )?.consentFingerprint
      if (!reviewedFingerprint) {
        throw new Error('The host did not discover the fixture plugin')
      }
      await host.client.call('plugins.consent', {
        pluginKey,
        reviewedFingerprint,
        decision: 'approve'
      })
      await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
      await host.client.call('terminal.create', {
        worktree: `path:${testRepoPath}`,
        title: 'Plugin workspace'
      })
      const client = await launchPairedElectronClient(host.offer, testInfo, 'remote plugin panel')
      try {
        const findWorktree = () =>
          client.page.evaluate((path) => {
            const store: AppStore | undefined = window.__store
            const state = store?.getState()
            const repo = state?.repos.find((row) => row.path === path)
            return repo ? state?.worktreesByRepo[repo.id]?.[0]?.id : undefined
          }, testRepoPath)
        await expect.poll(findWorktree).toBeTruthy()
        const worktreeId = await findWorktree()
        if (!worktreeId) {
          throw new Error('The paired workspace was not found')
        }
        await client.page.evaluate(
          ({ worktreeId, environmentId }) =>
            window.__store?.getState().setActiveWorktree(worktreeId, `runtime:${environmentId}`),
          { worktreeId, environmentId: client.environmentId }
        )
        await client.page.getByRole('button', { name: 'New tab', exact: true }).first().click()
        await client.page.getByRole('menuitem', { name: 'Host plugin: Local App Sample' }).click()
        const iframe = client.page.locator('iframe[title="Local App Sample"]')
        await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')
        const panel = client.page.frameLocator('iframe[title="Local App Sample"]')
        await expect(panel.getByRole('heading', { name: 'Local App Sample' })).toBeVisible()
        await expect(panel.locator('#tick')).toContainText('id ')
        await expect(panel.locator('#status')).toContainText('"startedAt"')
        await panel.getByRole('button', { name: 'Ping worker' }).dispatchEvent('click')
        await expect(panel.locator('#pong')).toContainText('worker replied')
        await host.client.call('plugins.setEnabled', { pluginKey, enabled: false })
        await expect(iframe).toHaveCount(0)
      } finally {
        await client.dispose()
      }
    } finally {
      await host.dispose()
    }
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})
