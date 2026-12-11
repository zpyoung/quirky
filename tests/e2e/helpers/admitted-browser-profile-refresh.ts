import type { TestInfo } from '@stablyai/playwright-test'
import type { ElectronTestDriver } from './electron-without-focus-emulation'
import type { PairedElectronClient } from './paired-electron-client'
import { expect } from './quirky-app'

export async function qualifyAdmittedBrowserProfileRefresh(
  { app, page }: PairedElectronClient<ElectronTestDriver>,
  repoPath: string,
  fixtureUrl: string,
  testInfo: TestInfo
): Promise<void> {
  const url = new URL('/profile-refresh', fixtureUrl).href
  const { first, second, workspaceId, pageId } = await page.evaluate(
    async ({ repoPath, url }) => {
      const store = window.__store!
      await store.getState().setActiveRuntimeEnvironmentPreference(null)
      const added = await window.api.repos.add({
        path: repoPath,
        displayName: 'Local profile witness'
      })
      if ('error' in added) {
        throw new Error(added.error)
      }
      await store.getState().fetchReposForAllHosts()
      await store.getState().fetchWorktrees(added.repo.id, { forceLocalOwner: true })
      const worktree = store
        .getState()
        .worktreesByRepo[added.repo.id]?.find((row) => row.isMainWorktree)
      if (!worktree) {
        throw new Error('Local witness checkout missing')
      }
      store.getState().setActiveWorktree(worktree.id, 'local')
      const first = await window.api.browser.sessionCreateProfile({
        scope: 'isolated',
        label: 'Refresh witness'
      })
      const second = await window.api.browser.sessionCreateProfile({
        scope: 'isolated',
        label: 'Isolation witness'
      })
      if (!first || !second) {
        throw new Error('Failed to create scratch profiles')
      }
      await store.getState().fetchBrowserSessionProfiles('local')
      const tab = store.getState().createBrowserTab(worktree.id, url, {
        activate: true,
        browserRuntimeEnvironmentId: null,
        executionHostId: 'local',
        sessionProfileId: first.id
      })
      if (!tab.activePageId) {
        throw new Error('Scratch tab did not create a page')
      }
      return { first, second, workspaceId: tab.id, pageId: tab.activePageId }
    },
    { repoPath, url }
  )

  const readGuest = (partition: string) =>
    page.evaluate(
      async ({ pageId, partition, url }) => {
        for (const tag of document.querySelectorAll<Electron.WebviewTag>('webview')) {
          if (tag.getAttribute('partition') !== partition) {
            continue
          }
          try {
            const id = tag.getWebContentsId()
            if (
              tag.getURL() !== url ||
              !(await window.api.browser.isGuestRegistered({
                browserPageId: pageId,
                webContentsId: id
              }))
            ) {
              continue
            }
            const data: { marker: string | null; cookie: string; storage: string | null } =
              await tag.executeJavaScript(`({
          marker: document.querySelector('#marker')?.textContent ?? null,
          cookie: document.cookie,
          storage: localStorage.getItem('profile-witness')
        })`)
            return { id, ...data }
          } catch {
            // A real webview can be in the middle of attachment or retirement.
          }
        }
        return null
      },
      { pageId, partition, url }
    )

  await expect
    .poll(() => readGuest(first.partition), { timeout: 30_000 })
    .toMatchObject({ marker: 'client-hosted-marker' })
  const original = await readGuest(first.partition)
  if (!original) {
    throw new Error('The registered scratch guest disappeared before refresh')
  }
  await app.evaluate(async ({ webContents }, id) => {
    await webContents.fromId(id)?.executeJavaScript(`
      document.cookie = 'profile-witness=kept; SameSite=Lax';
      localStorage.setItem('profile-witness', 'kept');
    `)
  }, original.id)
  const origin = new URL(url).origin
  expect(
    await page.evaluate(
      ({ profileId, origin }) =>
        window.api.browser.sitePermissionsSet({
          profileId,
          origin,
          permission: 'location',
          decision: 'block'
        }),
      { profileId: first.id, origin }
    )
  ).toContainEqual({ origin, decisions: { location: 'block' } })

  // Fault only the Settings catalog observation. Main lookup, attach, cookies and permissions are real.
  await page.evaluate(async (profileId) => {
    const store = window.__store!
    const lists = store.getState().browserSessionProfilesByHostId
    store.setState({
      browserSessionProfilesByHostId: {
        ...lists,
        local: lists.local?.filter((profile) => profile.id !== profileId) ?? []
      }
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    await promise
  }, first.id)
  expect(await readGuest(first.partition)).toMatchObject({
    id: original.id,
    cookie: 'profile-witness=kept',
    storage: 'kept'
  })
  await app.evaluate(async ({ webContents }, id) => {
    const guest = webContents.fromId(id)
    if (!guest) {
      throw new Error('The admitted guest was replaced before reload')
    }
    const { promise, resolve } = Promise.withResolvers<void>()
    guest.once('did-finish-load', () => resolve())
    guest.reload()
    await promise
  }, original.id)
  expect(await readGuest(first.partition)).toMatchObject({
    id: original.id,
    cookie: 'profile-witness=kept',
    storage: 'kept'
  })
  await page.screenshot({ path: testInfo.outputPath('admitted-browser-profile-refresh.png') })

  await page.evaluate(
    ({ workspaceId, profileId }) => {
      window.__store!.getState().switchBrowserTabProfile(workspaceId, profileId)
    },
    { workspaceId, profileId: second.id }
  )
  await expect
    .poll(() => readGuest(second.partition), { timeout: 30_000 })
    .toMatchObject({
      marker: 'client-hosted-marker',
      cookie: '',
      storage: null
    })
  expect(
    await page.evaluate(
      (profileId) => window.api.browser.sitePermissionsList({ profileId }),
      second.id
    )
  ).toEqual([])
  expect(await app.evaluate(({ webContents }, id) => !webContents.fromId(id), original.id)).toBe(
    true
  )

  const replacement = await readGuest(second.partition)
  if (!replacement) {
    throw new Error('The replacement scratch guest is not registered')
  }
  expect(
    await page.evaluate(
      (profileId) => window.api.browser.sessionDeleteProfile({ profileId }),
      second.id
    )
  ).toBe(true)
  await expect
    .poll(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id), replacement.id))
    .toBe(true)
  await expect(page.locator(`webview[partition="${second.partition}"]`)).toHaveCount(0)
  expect(
    await page.evaluate(
      (profileId) => window.api.browser.sessionResolvePartition({ profileId }),
      second.id
    )
  ).toBeNull()
  expect(
    await app.evaluate(
      ({ webContents }, url) =>
        webContents.getAllWebContents().filter((item) => item.getURL() === url).length,
      url
    )
  ).toBe(0)
}
