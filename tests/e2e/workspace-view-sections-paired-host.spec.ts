/**
 * A saved view's section on All catches up on its own with a tag edit its paired host took while
 * the link was down, and the workspace keeps its place throughout.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../src/shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { decodePairingOffer, encodePairingOffer } from '../../src/shared/pairing'
import { NO_WORKSPACE_ROW_FILTERS } from '../../src/shared/workspace-view/workspace-row-filters'
import { cleanupE2EDaemons } from './helpers/electron-process-shutdown'
import { startFreezableTcpProxy, type FreezableTcpProxy } from './helpers/freezable-tcp-proxy'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

/** Where the paired host's workspaces sit by hand, as this window holds it. */
function storedPlacement(page: Page) {
  return page.evaluate(() => {
    const state = window.__store!.getState()
    return {
      projects: state.repos.map((repo) => [repo.id, repo.projectGroupId, repo.projectGroupOrder]),
      worktrees: state
        .allWorktrees()
        .map((worktree) => [worktree.id, worktree.projectGroupId, worktree.manualOrder])
    }
  })
}

function hostIsReachable(page: Page, environmentId: string): Promise<boolean> {
  return page.evaluate(
    (id) =>
      (window.__store!.getState().runtimeStatusByEnvironmentId.get(id)?.status ?? null) !== null,
    environmentId
  )
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const screenshot = await cdp.send('Page.captureScreenshot')
  const file = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, Buffer.from(screenshot.data, 'base64'))
  await testInfo.attach(`${name}.png`, { path: file, contentType: 'image/png' })
  await cdp.detach()
}

test('a section refills when its paired host comes back with a new tag', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(420_000)
  const host = await launchHeadlessPairedRuntimeHost()
  let client: PairedElectronClient | null = null
  let proxy: FreezableTcpProxy | null = null
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('worktreeTag.create', { name: 'urgent' })
    const decoded = decodePairingOffer(host.offer.pairingUrl)
    if (!('endpoint' in decoded)) {
      throw new Error('expected a direct pairing offer')
    }
    const endpoint = new URL(decoded.endpoint)
    proxy = await startFreezableTcpProxy(endpoint.hostname, Number(endpoint.port))
    endpoint.port = String(proxy.port)
    client = await launchPairedElectronClient(
      { pairingUrl: encodePairingOffer({ ...decoded, endpoint: endpoint.toString() }) },
      testInfo,
      'view sections'
    )
    const { page, environmentId } = client
    await waitForSessionReady(page)
    await expect
      .poll(() => page.evaluate(() => window.__store?.getState().allWorktrees()[0]?.id ?? null), {
        timeout: 60_000
      })
      .not.toBeNull()
    const worktreeId = await page.evaluate(
      ({ filters, activityFilters }) => {
        const store = window.__store!
        const state = store.getState()
        state.setSidebarOpen(true)
        state.setShowSleepingWorkspaces(true)
        state.setHideDefaultBranchWorkspace(false)
        store.setState({ workspaceActivityWindow: 'all' })
        state.setGroupBy('repo')
        state.setSavedWorkspaceViews([
          {
            id: 'view-urgent',
            name: 'Urgent work',
            starred: true,
            filters: { ...filters, tags: ['urgent'] },
            activityFilters,
            groupBy: 'none',
            sortBy: 'name',
            createdAt: 0
          }
        ])
        state.setWorkspaceViewSections([{ viewId: 'view-urgent', name: 'Urgent work' }])
        return state.allWorktrees()[0].id
      },
      {
        filters: NO_WORKSPACE_ROW_FILTERS,
        activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
      }
    )

    const sidebar = page.locator('[data-worktree-sidebar]')
    const listed = (inSection: boolean): Promise<string[]> =>
      sidebar
        .locator('[role="option"][data-worktree-row-key]')
        .evaluateAll(
          (rows, wantsSection) =>
            rows
              .filter(
                (row) =>
                  (row.getAttribute('data-worktree-row-key') ?? '').includes('view-section:') ===
                  wantsSection
              )
              .map((row) => row.getAttribute('data-worktree-id') ?? ''),
          inSection
        )
    const note = sidebar.locator('[data-view-section-note]')

    await expect(note).toHaveText('No matches', { timeout: 60_000 })
    await expect.poll(() => listed(false)).toContain(worktreeId)
    expect(await listed(true)).toEqual([])
    const ownRows = await listed(false)
    const placement = await storedPlacement(page)

    proxy.cut('reset')
    await expect.poll(() => hostIsReachable(page, environmentId), { timeout: 90_000 }).toBe(false)
    await host.client.call('worktree.set', {
      worktree: `id:${worktreeId}`,
      addTags: ['urgent']
    })
    // The host is only away: its tag is not deleted, and its edit has not arrived.
    await expect(note).toHaveText('No matches')
    expect(await listed(true)).toEqual([])
    await capture(page, testInfo, 'view-sections-host-away')

    proxy.restore()
    await expect.poll(() => listed(true), { timeout: 120_000 }).toEqual([worktreeId])
    await expect(note).toHaveCount(0)
    expect(await listed(false)).toEqual(ownRows)
    expect(await storedPlacement(page)).toEqual(placement)
    await capture(page, testInfo, 'view-sections-host-back')
  } finally {
    if (client) {
      await cleanupE2EDaemons(client.userDataDir).catch(() => undefined)
      await client.dispose()
    }
    await proxy?.close()
    await host.dispose()
  }
})
