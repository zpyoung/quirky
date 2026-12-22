import type { ElectronApplication } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { startQuirkydConvertHost } from './helpers/quirkyd-convert-host'
import { seedSavedSshHost } from './helpers/saved-ssh-host-seed'
import { connectAndAddProjects, serverCall } from './helpers/quirkyd-convert-flow'
import { waitForSessionReady, waitForStartupWorktreeRefresh } from './helpers/store'
import { dismissTransientAnnouncement } from './helpers/ssh-config-host-picker'
import { openFileExplorer } from './helpers/file-explorer'
import { toRuntimeExecutionHostId } from '../../src/shared/execution-host'
import { folderWorkspaceKey } from '../../src/shared/workspace-scope'
import { QUIRKYD_TEMPLATE, skipUnlessManagedDockerHost } from './helpers/quirkyd-managed-workspace'

skipUnlessManagedDockerHost()

for (const selectedHost of ['A', 'B'] as const) {
  test(`same-path folder explorer follows selected host ${selectedHost}`, async (// oxlint-disable-next-line no-empty-pattern -- This exercise owns its app launch.
  {}, testInfo) => {
    test.setTimeout(5 * 60_000)
    const hostA = startQuirkydConvertHost('docker', testInfo)
    const hostB = startQuirkydConvertHost('docker', testInfo)
    const session = createRestartSession(testInfo, {
      QUIRKY_QUIRKYD_TEMPLATE_PATH: QUIRKYD_TEMPLATE!
    })
    let app: ElectronApplication | null = null
    try {
      if (!hostA.exec || !hostB.exec) {
        throw new Error('Docker controls unavailable')
      }
      const folderPath = '/tmp/quirky-same-path-folder'
      hostA.exec(
        `mkdir -p '${folderPath}/nested' && printf 'initial A\n' > '${folderPath}/INITIAL_A.txt' && printf 'nested A\n' > '${folderPath}/nested/NESTED_A.txt'`
      )
      hostB.exec(
        `mkdir -p '${folderPath}/nested' && printf 'initial B\n' > '${folderPath}/INITIAL_B.txt' && printf 'nested B\n' > '${folderPath}/nested/NESTED_B.txt'`
      )
      const first = await session.launch()
      app = first.app
      await waitForSessionReady(first.page)
      await session.close(app)
      app = null
      // Seeded ids are timestamps.
      const targetA = seedSavedSshHost(session.userDataDir, hostA.input)
      await new Promise((resolve) => setTimeout(resolve, 5))
      const targetB = seedSavedSshHost(session.userDataDir, hostB.input)
      const restarted = await session.launch()
      app = restarted.app
      const page = restarted.page
      page.on('console', (message) => {
        if (message.text().startsWith('[file-change-event]') || message.type() === 'error') {
          console.log('[renderer]', message.text())
        }
      })
      await waitForSessionReady(page)
      const projectsA = await connectAndAddProjects(page, {
        targetId: targetA,
        repoPath: hostA.remoteRepoPath,
        folderPath,
        folderName: 'Folder host A'
      })
      const projectsB = await connectAndAddProjects(page, {
        targetId: targetB,
        repoPath: hostB.remoteRepoPath,
        folderPath,
        folderName: 'Folder host B'
      })
      await waitForStartupWorktreeRefresh(page)
      await dismissTransientAnnouncement(page)
      await page.evaluate(() => {
        window.addEventListener('quirky:worktree-file-change', (event) => {
          if (event instanceof CustomEvent) {
            console.log('[file-change-event]', JSON.stringify(event.detail))
          }
        })
      })
      const [index, projects, host, marker] =
        selectedHost === 'A'
          ? ([0, projectsA, hostA, 'HOST_A_READY.txt'] as const)
          : ([1, projectsB, hostB, 'HOST_B_READY.txt'] as const)
      const worktreeId = folderWorkspaceKey(projects.folderId)
      await page.evaluate(
        ({ id, hostId }) => window.__store?.getState().setActiveFolderWorkspace(id, hostId),
        {
          id: projects.folderId,
          hostId: toRuntimeExecutionHostId(projects.environmentId)
        }
      )
      await expect
        .poll(() => page.evaluate(() => window.__store?.getState().activeWorkspaceExecutionHostId))
        .toBe(toRuntimeExecutionHostId(projects.environmentId))
      await openFileExplorer(page)
      await expect(page.getByText(`INITIAL_${selectedHost}.txt`, { exact: true })).toBeVisible()
      await expect(
        page.getByText(`INITIAL_${selectedHost === 'A' ? 'B' : 'A'}.txt`, { exact: true })
      ).toHaveCount(0)
      await page
        .locator('[data-quirky-explorer-shell]')
        .getByRole('button', { name: 'nested', exact: true })
        .click()
      await expect(page.getByText(`NESTED_${selectedHost}.txt`, { exact: true })).toBeVisible()
      console.log(
        '[selected-folder-host]',
        index,
        await page.evaluate(() => {
          const state = window.__store?.getState()
          return {
            id: state?.activeWorktreeId,
            host: state?.activeWorkspaceExecutionHostId,
            settingsHost: state?.settings?.activeRuntimeEnvironmentId,
            files: state?.openFiles.map((file) => ({
              id: file.id,
              owner: file.runtimeEnvironmentId
            }))
          }
        })
      )
      const changed = page.waitForEvent('console', {
        predicate: (message) =>
          message.text().startsWith('[file-change-event]') &&
          message.text().includes(marker) &&
          message.text().includes(projects.environmentId),
        timeout: 15_000
      })
      host.exec?.(`printf 'host ${index}\n' > '${folderPath}/${marker}'`)
      console.log(
        '[positive-host-file]',
        await serverCall(page, projects.environmentId, 'files.read', {
          worktree: `id:${worktreeId}`,
          relativePath: marker
        })
      )
      await changed
      await page.screenshot({ path: testInfo.outputPath('selected-host-explorer-observed.png') })
      await expect(page.getByText(marker, { exact: true })).toBeVisible({ timeout: 10_000 })
      await page.screenshot({ path: testInfo.outputPath('selected-host-explorer-refreshed.png') })
      const otherHost = selectedHost === 'A' ? hostB : hostA
      otherHost.exec?.(`printf 'other host\n' > '${folderPath}/OTHER_HOST_ONLY.txt'`)
      await expect(page.getByText('OTHER_HOST_ONLY.txt', { exact: true })).toHaveCount(0)
      host.exec?.(`rm '${folderPath}/${marker}'`)
      await expect(page.getByText(marker, { exact: true })).toHaveCount(0, { timeout: 10_000 })
      await page.screenshot({ path: testInfo.outputPath(`host-${index}-folder-watch.png`) })
      const otherName = selectedHost === 'A' ? 'B' : 'A'
      const otherProjects = selectedHost === 'A' ? projectsB : projectsA
      await page
        .getByRole('option')
        .filter({ hasText: `Folder host ${otherName}` })
        .click()
      await expect
        .poll(() => page.evaluate(() => window.__store?.getState().activeWorkspaceExecutionHostId))
        .toBe(toRuntimeExecutionHostId(otherProjects.environmentId))
      console.log(
        '[switched-host-positive-read]',
        await serverCall(page, otherProjects.environmentId, 'files.read', {
          worktree: `id:${folderWorkspaceKey(otherProjects.folderId)}`,
          relativePath: `INITIAL_${otherName}.txt`
        })
      )
      await page.screenshot({ path: testInfo.outputPath('same-path-host-switch-observed.png') })
      await expect(page.getByText(`INITIAL_${otherName}.txt`, { exact: true })).toBeVisible({
        timeout: 10_000
      })
      await expect(page.getByText(`INITIAL_${selectedHost}.txt`, { exact: true })).toHaveCount(0)
      await page
        .locator('[data-quirky-explorer-shell]')
        .getByRole('button', { name: 'nested', exact: true })
        .click()
      await expect(page.getByText(`NESTED_${otherName}.txt`, { exact: true })).toBeVisible()
      await expect(page.getByText(`NESTED_${selectedHost}.txt`, { exact: true })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('same-path-host-switch-refreshed.png') })
      await page.waitForTimeout(1_000)
      const switchedMarker = `SWITCHED_HOST_${otherName}.txt`
      const switchedChange = page.waitForEvent('console', {
        predicate: (message) =>
          message.text().startsWith('[file-change-event]') &&
          message.text().includes(switchedMarker) &&
          message.text().includes(otherProjects.environmentId),
        timeout: 15_000
      })
      otherHost.exec?.(`printf 'switched host\\n' > '${folderPath}/${switchedMarker}'`)
      console.log(
        '[switched-host-created-file]',
        await serverCall(page, otherProjects.environmentId, 'files.read', {
          worktree: `id:${folderWorkspaceKey(otherProjects.folderId)}`,
          relativePath: switchedMarker
        })
      )
      await page.screenshot({ path: testInfo.outputPath('switched-host-new-file-observed.png') })
      await switchedChange
      await expect(page.getByText(switchedMarker, { exact: true })).toBeVisible({ timeout: 10_000 })
      await page.screenshot({ path: testInfo.outputPath('switched-host-new-file-visible.png') })
      await page
        .getByRole('option')
        .filter({ hasText: `Folder host ${selectedHost}` })
        .click()
      await expect(page.getByText(`INITIAL_${selectedHost}.txt`, { exact: true })).toBeVisible({
        timeout: 10_000
      })
      await expect(page.getByText(`INITIAL_${otherName}.txt`, { exact: true })).toHaveCount(0)
      await expect(page.getByText(`NESTED_${selectedHost}.txt`, { exact: true })).toBeVisible()
      await page.evaluate(() => window.__store?.getState().setRightSidebarOpen(false))
      await expect
        .poll(() => page.evaluate(() => window.__store?.getState().rightSidebarOpen))
        .toBe(false)
      await page.evaluate(() => window.__store?.getState().setRightSidebarOpen(true))
      await expect(page.getByText(`NESTED_${selectedHost}.txt`, { exact: true })).toBeVisible()
    } finally {
      if (app) {
        await session.close(app)
      }
      await session.dispose()
      hostA.cleanup()
      hostB.cleanup()
    }
  })
}
