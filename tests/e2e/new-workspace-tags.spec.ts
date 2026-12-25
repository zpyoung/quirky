import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { test, expect } from './helpers/quirky-app'
import { openSidebarWorkspaceComposer } from './helpers/sidebar-project-dialog'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test.use({ quirkyAppExtraEnv: { QUIRKY_BACKGROUND_LAUNCH: '1' } })

function checkoutCount(repoPath: string): number {
  return execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoPath,
    encoding: 'utf8'
  })
    .split('\n')
    .filter((line) => line.startsWith('worktree ')).length
}

/** The tags the store holds for a workspace by name; null until it is listed. */
function storedTags(page: Page, name: string): Promise<string[] | null> {
  return page.evaluate((displayName) => {
    const worktree = window
      .__store!.getState()
      .allWorktrees()
      .find((entry) => entry.displayName === displayName)
    return worktree ? [...(worktree.tags ?? [])].sort() : null
  }, name)
}

function hostTags(page: Page): Promise<unknown> {
  return page.evaluate(() => window.api.runtime.call({ method: 'worktreeTag.list' }))
}

async function createHostTag(page: Page): Promise<void> {
  const reply = await page.evaluate(() =>
    window.api.runtime.call({
      method: 'worktreeTag.create',
      params: { name: 'Backend', color: 'blue' }
    })
  )
  expect(reply).toMatchObject({ ok: true })
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const screenshot = await cdp.send('Page.captureScreenshot')
  const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, Buffer.from(screenshot.data, 'base64'))
  await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' })
  await cdp.detach()
}

test('the composer creates tagged and untagged workspaces', async ({
  quirkyPage,
  testRepoPath
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await quirkyPage.evaluate(() => {
    const store = window.__store!
    const state = store.getState()
    store.setState({ settings: { ...state.settings!, defaultTuiAgent: 'blank' } })
  })
  await createHostTag(quirkyPage)
  const before = checkoutCount(testRepoPath)

  await openSidebarWorkspaceComposer(quirkyPage)
  const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
  const nameInput = dialog.locator('[data-workspace-name-input="true"]')
  await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
  const tagsPicker = dialog.getByRole('combobox', { name: /^Tags/ })
  await tagsPicker.click()
  const search = quirkyPage.getByPlaceholder('Search or create a tag')
  await search.fill('back')
  await quirkyPage.getByRole('option', { name: 'Backend' }).click()
  await search.fill('Needs design')
  await quirkyPage.getByRole('option', { name: 'Create “Needs design”' }).click()
  await search.press('Escape')
  await expect(search).toHaveCount(0)
  await expect(tagsPicker).toContainText('Backend')
  await expect(tagsPicker).toContainText('Needs design')
  await capture(quirkyPage, testInfo, 'new-workspace-tags-composer')

  await nameInput.fill('tagged-from-composer')
  await dialog.getByRole('button', { name: /^Create/ }).click()
  await expect
    .poll(() => storedTags(quirkyPage, 'tagged-from-composer'), { timeout: 30_000 })
    .toEqual(['Backend', 'Needs design'])
  await expect(dialog).toHaveCount(0)
  expect(checkoutCount(testRepoPath)).toBe(before + 1)
  expect(await hostTags(quirkyPage)).toMatchObject({
    ok: true,
    result: {
      tags: expect.arrayContaining([
        expect.objectContaining({ name: 'Backend', color: 'blue' }),
        expect.objectContaining({ name: 'Needs design', color: null })
      ])
    }
  })
  await capture(quirkyPage, testInfo, 'new-workspace-tags-created')

  await openSidebarWorkspaceComposer(quirkyPage)
  await nameInput.fill('untagged-from-composer')
  await dialog.getByRole('button', { name: /^Create/ }).click()
  await expect
    .poll(() => storedTags(quirkyPage, 'untagged-from-composer'), { timeout: 30_000 })
    .toEqual([])
})

test('a paired phone creates a tagged workspace once, even when it repeats the create', async ({
  quirkyPage,
  testRepoPath
}) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await createHostTag(quirkyPage)
  const repoId = await quirkyPage.evaluate(() => window.__store!.getState().repos[0].id)
  const before = checkoutCount(testRepoPath)
  const create = {
    repo: `id:${repoId}`,
    name: 'tagged-from-phone',
    displayName: 'tagged-from-phone',
    displayNameKind: 'user',
    setupDecision: 'skip',
    tags: ['backend', 'Phone', 'PHONE'],
    clientMutationId: 'e2e-tagged-from-phone'
  }

  const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
  try {
    expect(await phone.call('worktreeTag.list')).toMatchObject({
      tags: [expect.objectContaining({ name: 'Backend' })]
    })
    type Created = { worktree: { id: string; tags?: string[] } }
    const first = await phone.call<Created>('worktree.create', create, 60_000)
    expect([...(first.worktree.tags ?? [])].sort()).toEqual(['Backend', 'Phone'])

    const repeated = await phone.call<Created>('worktree.create', create, 60_000)
    expect(repeated.worktree.id).toBe(first.worktree.id)
    expect(checkoutCount(testRepoPath)).toBe(before + 1)
    await expect
      .poll(() => storedTags(quirkyPage, 'tagged-from-phone'), { timeout: 30_000 })
      .toEqual(['Backend', 'Phone'])
  } finally {
    phone.dispose()
  }
})
