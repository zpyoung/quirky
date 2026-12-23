import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady, waitForStartupWorktreeRefresh } from './helpers/store'
import {
  cleanupDockerSshHostTarget,
  DOCKER_SSH_HOST_REMOTE_REPO_PATH,
  startDockerSshHostTarget
} from './helpers/docker-ssh-host-target'
import { seedSavedSshHost } from './helpers/saved-ssh-host-seed'
import {
  startSshRemoteOnlyBrowserFixture,
  readSshRemoteOnlyRequests,
  SSH_REMOTE_ONLY_ORIGIN,
  SSH_REMOTE_ONLY_COOKIE_NAME,
  SSH_REMOTE_ONLY_COOKIE_VALUE
} from './helpers/ssh-remote-only-browser-fixture'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../src/shared/quirky-profiles'
import { getQuirkydSshDeployment } from '../../src/shared/runtime-environments'
import { deriveBrowserRoutePartition } from '../../src/main/browser/browser-route-identity'
import { sshExecutionHostStorageIdentity } from '../../src/main/browser/browser-execution-host-storage-identity'
import { connectAndAddProjects, reconnect } from './helpers/quirkyd-convert-flow'
import { navigateGuest } from './helpers/browser-split-guest-probes'
import { QUIRKYD_TEMPLATE, skipUnlessManagedDockerHost } from './helpers/quirkyd-managed-workspace'

skipUnlessManagedDockerHost()

/** The partition holding this SSH host's browser storage (local-ssh-browser-partitions). */
function hostBrowserPartition(targetId: string): string {
  return deriveBrowserRoutePartition({
    quirkyProfileId: DEFAULT_LOCAL_QUIRKY_PROFILE_ID,
    browserProfileId: 'default',
    authorityConnectionIdentity: JSON.stringify([
      'quirky-local-ssh-browser',
      1,
      DEFAULT_LOCAL_QUIRKY_PROFILE_ID
    ]),
    executionHostIdentity: sshExecutionHostStorageIdentity(targetId)
  }).partition
}

async function guestMarker(page: Page, tabId: string): Promise<unknown> {
  return page.evaluate(async (id) => {
    const guest = document.querySelector<Electron.WebviewTag>(
      `[data-browser-overlay-tab-id="${id}"] webview`
    )
    try {
      return await guest?.executeJavaScript('document.querySelector("#marker")?.textContent')
    } catch {
      return null
    }
  }, tabId)
}

test('browser tabs on a managed SSH host keep SSH routing and login cookies', async (// oxlint-disable-next-line no-empty-pattern -- Owns app launch.
{}, testInfo) => {
  test.setTimeout(5 * 60_000)
  const target = startDockerSshHostTarget(testInfo)
  const session = createRestartSession(testInfo, {
    QUIRKY_QUIRKYD_TEMPLATE_PATH: QUIRKYD_TEMPLATE!
  })
  let app: ElectronApplication | null = null
  try {
    startSshRemoteOnlyBrowserFixture(target)
    // The first launch only creates the profile the SSH host is saved into.
    const first = await session.launch()
    app = first.app
    await waitForSessionReady(first.page)
    await session.close(first.app)
    app = null
    const targetId = seedSavedSshHost(session.userDataDir, {
      label: `quirkyd browser routing E2E ${Date.now()}`,
      host: target.host,
      port: target.port,
      username: 'root',
      identityFile: target.identityFile,
      identitiesOnly: true,
      relayGracePeriodSeconds: 1
    })
    const launched = await session.launch()
    app = launched.app
    const page = launched.page
    await waitForSessionReady(page)
    const cookieMarker = `cookie:${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    // A login cookie from before the host had a server. The partition is bound first, since unbound
    // partition data is refused as browser_route_partition_binding_store_invalid.
    const partitionBefore = hostBrowserPartition(targetId)
    const bound = await page.evaluate(
      (targetId) =>
        window.api.browser.prepareSshWorkspacePartition({
          targetId,
          browserProfileId: 'default',
          skipProbe: true
        }),
      targetId
    )
    expect(bound.partition).toBe(partitionBefore)
    await app.evaluate(
      async ({ session }, cookie) => {
        const jar = session.fromPartition(cookie.partition).cookies
        await jar.set({
          url: cookie.url,
          name: cookie.name,
          value: cookie.value,
          expirationDate: Math.floor(Date.now() / 1000) + 3600
        })
        await jar.flushStore()
      },
      {
        partition: partitionBefore,
        url: `${SSH_REMOTE_ONLY_ORIGIN}/`,
        name: SSH_REMOTE_ONLY_COOKIE_NAME,
        value: SSH_REMOTE_ONLY_COOKIE_VALUE
      }
    )
    const remote = await connectAndAddProjects(page, {
      targetId,
      repoPath: DOCKER_SSH_HOST_REMOTE_REPO_PATH,
      folderPath: '/tmp'
    })
    const environment = (await page.evaluate(() => window.api.runtimeEnvironments.list())).find(
      (entry) => entry.id === remote.environmentId
    )
    if (!environment) {
      throw new Error('Missing managed environment')
    }
    const tabId = await page.evaluate(
      ({ worktreeId, environmentId, url }) => {
        const state = window.__store!.getState()
        state.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
        const tab = state.createBrowserTab(worktreeId, url, {
          title: 'First',
          activate: true,
          // the desktop hosts this page; an omitted value sends it to the server's own browser
          browserRuntimeEnvironmentId: null
        })
        if (tab.activePageId) {
          state.focusBrowserTabInWorktree(worktreeId, tab.activePageId, { surfacePane: true })
        }
        return tab.id
      },
      {
        worktreeId: remote.worktreeId,
        environmentId: environment.id,
        url: `${SSH_REMOTE_ONLY_ORIGIN}/login`
      }
    )
    // The tab reaches the host and sends the earlier cookie, with no new login.
    await expect(async () => {
      // A page that mounted before the host connected offers Retry, as it would to the user.
      const retry = page.getByRole('button', { name: 'Retry', exact: true })
      if (await retry.isVisible()) {
        await retry.click()
      }
      await navigateGuest(page, tabId, `${SSH_REMOTE_ONLY_ORIGIN}/echo/retained`)
      expect(await guestMarker(page, tabId)).toBe(cookieMarker)
    }).toPass({ timeout: 60_000 })
    expect(
      await page
        .locator(`[data-browser-overlay-tab-id="${tabId}"] webview`)
        .getAttribute('partition')
    ).toBe(partitionBefore)
    await expect.poll(() => guestMarker(page, tabId), { timeout: 30_000 }).toBe(cookieMarker)
    expect(readSshRemoteOnlyRequests(target)).toContainEqual({
      path: '/echo/retained',
      cookie: `${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    })
    expect(
      await page
        .locator(`[data-browser-overlay-tab-id="${tabId}"] webview`)
        .getAttribute('partition')
    ).toBe(partitionBefore)
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
    })
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('browser-first-tab.png') })
    await page.evaluate(
      async ({ worktreeId, url }) => {
        const state = window.__store?.getState()
        const groupId = state?.activeGroupIdByWorktree[worktreeId]
        if (!state || !groupId) {
          throw new Error('No active browser group')
        }
        state.setBrowserDefaultUrl(url)
        await state.openNewBrowserTabInActiveWorkspace(groupId)
      },
      { worktreeId: remote.worktreeId, url: `${SSH_REMOTE_ONLY_ORIGIN}/echo/control` }
    )
    await expect
      .poll(
        () => readSshRemoteOnlyRequests(target).some((request) => request.path === '/echo/control'),
        { timeout: 60_000 }
      )
      .toBe(true)
    await page.screenshot({ path: testInfo.outputPath('browser-new-tab-control.png') })
    const createdId = await page.evaluate(
      ({ worktreeId, retainedId }) => {
        const created = window.__store
          ?.getState()
          .browserTabsByWorktree[worktreeId]?.find((tab) => tab.id !== retainedId)
        if (!created) {
          throw new Error('Missing new browser tab')
        }
        return created.id
      },
      { worktreeId: remote.worktreeId, retainedId: tabId }
    )
    await expect.poll(() => guestMarker(page, createdId), { timeout: 30_000 }).toBe(cookieMarker)
    const partitionAfter = await page
      .locator(`[data-browser-overlay-tab-id="${createdId}"] webview`)
      .getAttribute('partition')
    expect(partitionAfter).toBe(partitionBefore)
    expect(readSshRemoteOnlyRequests(target)).toContainEqual({
      path: '/echo/control',
      cookie: `${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    })
    const generation = getQuirkydSshDeployment(environment)?.sshTargetGeneration
    if (generation === undefined) {
      throw new Error('Missing deployment registration')
    }
    const stale = await page.evaluate(
      async (args) => {
        try {
          await window.api.browser.prepareSshWorkspacePartition(args)
          return 'accepted'
        } catch (error) {
          return String(error)
        }
      },
      { targetId: remote.targetId, expectedSshTargetGeneration: generation + 1 }
    )
    expect(stale).toContain('browser_local_route_target_stale')
    await reconnect(page, remote.targetId)
    await navigateGuest(page, createdId, `${SSH_REMOTE_ONLY_ORIGIN}/echo/reconnect`)
    await expect.poll(() => guestMarker(page, createdId), { timeout: 30_000 }).toBe(cookieMarker)
    expect(readSshRemoteOnlyRequests(target)).toContainEqual({
      path: '/echo/reconnect',
      cookie: `${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    })
    await page.evaluate(
      ({ worktreeId, tabId }) => {
        const state = window.__store?.getState()
        const pageId = state?.browserTabsByWorktree[worktreeId]?.find(
          (tab) => tab.id === tabId
        )?.activePageId
        if (pageId) {
          state?.focusBrowserTabInWorktree(worktreeId, pageId, { surfacePane: true })
        }
      },
      { worktreeId: remote.worktreeId, tabId }
    )
    await navigateGuest(page, tabId, `${SSH_REMOTE_ONLY_ORIGIN}/echo/retained-reconnect`)
    await expect.poll(() => guestMarker(page, tabId), { timeout: 30_000 }).toBe(cookieMarker)
    expect(readSshRemoteOnlyRequests(target)).toContainEqual({
      path: '/echo/retained-reconnect',
      cookie: `${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    })
    console.log(
      '[managed-browser-route]',
      JSON.stringify({
        partitionBefore,
        partitionAfter,
        requests: readSshRemoteOnlyRequests(target)
      })
    )
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
    })
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('browser-retained-after-reconnect.png') })
    await session.close(app)
    app = null
    const restarted = await session.launch()
    app = restarted.app
    await waitForSessionReady(restarted.page)
    await waitForStartupWorktreeRefresh(restarted.page)
    console.log(
      '[retained-browser-restored]',
      JSON.stringify(
        await restarted.page.evaluate(() => {
          const state = window.__store?.getState()
          return {
            tabs: state?.browserTabsByWorktree,
            pages: state?.browserPagesByWorkspace,
            active: state?.activeWorktreeId,
            host: state?.activeWorkspaceExecutionHostId
          }
        })
      )
    )
    await restarted.page.evaluate(
      ({ worktreeId, environmentId, tabId }) => {
        const state = window.__store?.getState()
        state?.setActiveWorktree(worktreeId, `runtime:${environmentId}`)
        const pageId = state?.browserTabsByWorktree[worktreeId]?.find(
          (tab) => tab.id === tabId
        )?.activePageId
        if (pageId) {
          state?.focusBrowserTabInWorktree(worktreeId, pageId, { surfacePane: true })
        }
      },
      { worktreeId: remote.worktreeId, environmentId: environment.id, tabId }
    )
    await expect
      .poll(() => guestMarker(restarted.page, tabId), { timeout: 60_000 })
      .toBe(cookieMarker)
    await navigateGuest(restarted.page, tabId, `${SSH_REMOTE_ONLY_ORIGIN}/echo/retained-restart`)
    expect(readSshRemoteOnlyRequests(target)).toContainEqual({
      path: '/echo/retained-restart',
      cookie: `${SSH_REMOTE_ONLY_COOKIE_NAME}=${SSH_REMOTE_ONLY_COOKIE_VALUE}`
    })
    console.log('[retained-browser-restart]', JSON.stringify(readSshRemoteOnlyRequests(target)))
  } finally {
    if (app) {
      await session.close(app)
    }
    await session.dispose()
    cleanupDockerSshHostTarget(target)
  }
})
