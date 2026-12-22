import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { serverCall } from './helpers/quirkyd-convert-flow'
import { openFileExplorer } from './helpers/file-explorer'
import {
  activateManagedWorkspace,
  launchConvertedProfile,
  relaunchManagedApp,
  skipUnlessManagedDockerHost,
  withManagedHost
} from './helpers/quirkyd-managed-workspace'
import { folderWorkspaceKey } from '../../src/shared/workspace-scope'

skipUnlessManagedDockerHost()

function captureRendererMessages(page: Page): void {
  page.on('console', (message) => {
    if (
      message.type() === 'error' ||
      message.type() === 'warning' ||
      message.text().startsWith('[file-change-event]')
    ) {
      console.log('[renderer-event]', message.text())
    }
  })
}

for (const workspace of ['worktree', 'folder'] as const) {
  test(`remote ${workspace} explorer receives host-created files after server restart`, async (// oxlint-disable-next-line no-empty-pattern -- This exercise owns its app launch.
  {}, testInfo) => {
    test.setTimeout(5 * 60_000)
    await withManagedHost(testInfo, async (fixture) => {
      const { host } = fixture
      if (!host.exec) {
        throw new Error('Docker controls are unavailable')
      }
      const execute = host.exec
      const folderPath = '/tmp/quirky-explorer-folder'
      execute(`mkdir -p '${folderPath}'`)
      const { seeded, environmentId } = await launchConvertedProfile(fixture, {
        folderPath,
        onLaunch: captureRendererMessages
      })
      const page = await relaunchManagedApp(fixture, captureRendererMessages)
      const folderId = await page.evaluate(
        (path) =>
          window.__store?.getState().folderWorkspaces.find((folder) => folder.folderPath === path)
            ?.id,
        folderPath
      )
      if (!folderId) {
        throw new Error('Converted folder workspace was not restored')
      }
      const worktreeId = workspace === 'folder' ? folderWorkspaceKey(folderId) : seeded.worktreeId
      const rootPath = workspace === 'folder' ? folderPath : host.remoteRepoPath
      await activateManagedWorkspace(page, worktreeId, environmentId)
      await openFileExplorer(page)
      await page.evaluate(() => {
        window.addEventListener('quirky:worktree-file-change', (event) => {
          if (event instanceof CustomEvent) {
            console.log('[file-change-event]', JSON.stringify(event.detail))
          }
        })
      })
      const namedReadyFile: string[] = []
      page.on('console', (message) => {
        const text = message.text()
        if (text.startsWith('[file-change-event]') && text.includes('WATCH_READY.txt')) {
          namedReadyFile.push(text)
        }
      })
      // A write before the watcher is installed arrives as a re-read of the whole folder, naming
      // no file, so keep writing until an event proves the watcher is live.
      await expect
        .poll(
          () => {
            execute(`printf 'ready\n' >> '${rootPath}/WATCH_READY.txt'`)
            return namedReadyFile.length
          },
          { timeout: 30_000 }
        )
        .toBeGreaterThan(0)
      await expect(page.getByText('WATCH_READY.txt', { exact: true })).toBeVisible({
        timeout: 30_000
      })
      const serverPids = (): string =>
        execute(
          'for f in /root/.quirky-remote/quirkyd-*/.quirkyd-pid; do pid=$(cat "$f" 2>/dev/null) && kill -0 "$pid" 2>/dev/null && echo "$pid"; done; true'
        ).trim()
      const before = serverPids()
      expect(before).toMatch(/^\d+$/)
      execute('kill -TERM $(cat /root/.quirky-remote/quirkyd-*/.quirkyd-pid)')
      await expect.poll(serverPids, { timeout: 30_000 }).toBe('')
      execute(`printf 'changed during outage\n' > '${rootPath}/DURING_OUTAGE.txt'`)
      await expect
        .poll(
          () =>
            page.evaluate(
              async ({ id, worktreeId }) => {
                const response = await window.api.runtimeEnvironments.call({
                  selector: id,
                  method: 'files.read',
                  params: { worktree: `id:${worktreeId}`, relativePath: 'DURING_OUTAGE.txt' }
                })
                return response.ok ? JSON.stringify(response.result) : ''
              },
              { id: environmentId, worktreeId }
            ),
          { timeout: 180_000 }
        )
        .toContain('changed during outage')
      console.log(
        '[managed-server-restart]',
        JSON.stringify({ before, after: serverPids(), workspace, worktreeId })
      )
      // Written while the restarted host may still be installing its watcher; the explorer must
      // show it whichever of the watcher event or the post-install re-read reports it.
      execute(`printf 'watcher recovered\n' > '${rootPath}/WATCH_RECOVERED.txt'`)
      const created = await serverCall(page, environmentId, 'files.read', {
        worktree: `id:${worktreeId}`,
        relativePath: 'WATCH_RECOVERED.txt'
      })
      console.log('[host-post-restart-file]', created)
      expect(created).toContain('watcher recovered')
      await expect(page.getByText('WATCH_RECOVERED.txt', { exact: true })).toBeVisible({
        timeout: 180_000
      })
      await page.screenshot({ path: testInfo.outputPath('remote-explorer-observed.png') })
      await expect(page.getByText('DURING_OUTAGE.txt', { exact: true })).toBeVisible({
        timeout: 10_000
      })
      await page.screenshot({ path: testInfo.outputPath('remote-explorer-refreshed.png') })
    })
  })
}
