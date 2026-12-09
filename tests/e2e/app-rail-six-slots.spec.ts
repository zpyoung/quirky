import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { expect, test } from './helpers/quirky-app'
import {
  getActiveWorktreeId,
  getWorktreeTabs,
  switchToWorktree,
  waitForActiveWorktree,
  waitForSessionReady
} from './helpers/store'

function tool(page: Page, id: string) {
  return page.locator(`[data-rail-tool="${id}"]`)
}

function railPage(page: Page, id: string) {
  return page.locator(`[data-rail-page="${id}"]`)
}

function more(page: Page) {
  return page
    .locator('[data-rail-stripe="left"]')
    .getByRole('button', { name: 'More', exact: true })
}

async function reset(page: Page): Promise<void> {
  await more(page).click()
  await page.getByRole('menuitem', { name: 'Reset layout', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Reset layout', exact: true })).not.toBeVisible()
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('rail-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

for (const theme of ['dark', 'light'] as const) {
  test(`six slots and Workbench pages in ${theme}`, async ({
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await page.evaluate(
      (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value }),
      theme
    )
    await expect
      .poll(() => page.locator('html').evaluate((html) => html.classList.contains('dark')))
      .toBe(theme === 'dark')
    await reset(page)
    await expect(page.locator('[data-dock-slot]')).toHaveCount(2)
    await expect(page.locator('[data-dock-slot="left-top"]')).toHaveAttribute(
      'data-dock-tool',
      'worktrees'
    )
    await expect(page.locator('[data-dock-slot="right-top"]')).toHaveAttribute(
      'data-dock-tool',
      'avatar'
    )
    await capture(page, testInfo, 'workspace-first-launch')

    await tool(page, 'avatar').click()
    await expect(page.locator('[data-dock-slot="right-top"]')).toHaveCount(0)
    await tool(page, 'avatar').click()
    await tool(page, 'needs-you').click()
    await tool(page, 'issues').click()
    await expect(page.locator('[data-dock-slot="left-bottom"]')).toHaveAttribute(
      'data-dock-tool',
      'issues'
    )
    await expect(tool(page, 'needs-you')).toHaveAttribute('aria-pressed', 'false')
    await page
      .locator('[data-dock-tool="issues"]')
      .getByRole('button', { name: 'Open as page' })
      .click()
    await expect(page.locator('[data-dock-page]')).toBeVisible()
    await capture(page, testInfo, 'issues-page')
    await page.locator('[data-rail-window-bar]').getByRole('button', { name: 'Go back' }).click()
    await expect(page.locator('[data-dock-slot="left-bottom"]')).toBeVisible()

    await tool(page, 'files').click()
    await tool(page, 'loops').click()
    await expect(page.getByText('No loops running', { exact: true })).toBeVisible()
    const bottom = page.locator('[data-dock-slot="bottom-left"]')
    const frameWidth = await page.locator('[data-dock-frame]').evaluate((node) => node.clientWidth)
    expect(await bottom.evaluate((node) => node.getBoundingClientRect().width)).toBe(frameWidth)
    await capture(page, testInfo, 'loops-empty')
    await tool(page, 'session-info').click()
    await expect(page.locator('[data-dock-slot="bottom-right"]')).toBeVisible()
    await page.getByRole('separator', { name: 'Resize left column' }).press('ArrowRight')
    const leftWidth = await page
      .locator('[data-dock-slot="left-top"]')
      .evaluate((node) => node.getBoundingClientRect().width)
    const id = await getActiveWorktreeId(page)
    if (!id) {
      throw new Error('No seeded workspace opened')
    }
    const tabs = (await getWorktreeTabs(page, id)).map((tab) => tab.id)
    await capture(page, testInfo, 'workspace-default')

    await railPage(page, 'automations').click()
    await expect(page.locator('[data-dock-page]')).toBeVisible()
    await expect(bottom).not.toBeVisible()
    await expect(page.locator('[data-rail-stripe]')).toHaveCount(2)
    await capture(page, testInfo, 'automations-page')
    await page.keyboard.press('Escape')
    await expect(bottom).toBeVisible()
    expect(
      await page
        .locator('[data-dock-slot="left-top"]')
        .evaluate((node) => node.getBoundingClientRect().width)
    ).toBe(leftWidth)
    expect((await getWorktreeTabs(page, id)).map((tab) => tab.id)).toEqual(tabs)

    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const activeProfileId = await page.evaluate(
      async () => (await window.api.quirkyProfiles.list()).activeProfileId
    )
    const artifacts = path.join(getQuirkyProfileDirectory(activeProfileId, userData), 'artifacts')
    await mkdir(artifacts, { recursive: true })
    await writeFile(path.join(artifacts, 'rail-sample.md'), '# Sample rail artifact\n')
    await railPage(page, 'artifacts').click()
    await expect(page.getByText('rail-sample.md', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-page')
    await page.getByRole('checkbox', { name: 'Select rail-sample.md', exact: true }).click()
    await expect(page.getByText('1 selected', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-selection')
    const search = page.getByPlaceholder('Search artifacts')
    await search.fill('unmatched artifact')
    await expect(page.getByText('No matching artifacts', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-empty')
    await railPage(page, 'artifacts').click()
    await expect(bottom).toBeVisible()
    await railPage(page, 'automations').click()
    await railPage(page, 'artifacts').click()
    await expect(page.getByText('rail-sample.md', { exact: true })).toBeVisible()
    await page.reload()
    await waitForSessionReady(page)
    await expect(page.locator('[data-dock-page]')).toHaveCount(0)
    await expect(bottom).toBeVisible()

    const transfer = await page.evaluateHandle(() => new DataTransfer())
    await tool(page, 'issues').dispatchEvent('dragstart', { dataTransfer: transfer })
    await expect(page.locator('[data-rail-drop-target]')).toHaveCount(6)
    await capture(page, testInfo, 'workspace-dragging')
    await page
      .locator('[data-rail-group="right-top"]')
      .dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    await expect(
      page.locator('[data-rail-group="right-top"]').locator('[data-rail-tool="issues"]')
    ).toBeVisible()
    await tool(page, 'issues').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Hide from stripe' }).click()
    await expect(tool(page, 'issues')).toHaveCount(0)
    await more(page).click()
    await page.getByRole('menuitemcheckbox', { name: 'Issues', exact: true }).click()
    await expect(tool(page, 'issues')).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 450 })
    await expect(page.locator('[data-rail-folded-dot]')).toBeVisible()
    await expect(tool(page, 'issues')).toBeVisible()
    await more(page).click()
    await expect(page.getByText('Folded (window too short)', { exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Mobile', exact: true })).toBeVisible()
    await capture(page, testInfo, 'workspace-short')
  })
}

test('first run takes legacy widths and tabs without reopening a saved page', async ({
  quirkyPage: page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.evaluate(async () => {
    await window.__store?.getState().updateSettingsOrThrow({ showTasksButton: false })
    await window.api.ui.set({
      sidebarWidth: 280,
      rightSidebarWidth: 340,
      rightSidebarOpen: true,
      rightSidebarTab: 'source-control',
      activeView: 'automations'
    })
    localStorage.removeItem('quirky:app-rail-layout')
  })
  await page.reload()
  await waitForSessionReady(page)
  await expect(page.locator('[data-dock-page]')).toHaveCount(0)
  const panel = page.locator('[data-dock-tool="source-control"]')
  await expect(panel).toBeVisible()
  expect(await panel.evaluate((node) => node.getBoundingClientRect().width)).toBe(340)
  await expect(page.locator('[data-dock-tool="avatar"]')).toBeVisible()
  await expect(railPage(page, 'tasks')).toHaveCount(0)
  await more(page).click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Tasks', exact: true })).toBeVisible()
})

test('a folder workspace falls back to Files without overwriting Source control', async ({
  quirkyPage: page,
  seededRepoPath
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const worktreeId = await getActiveWorktreeId(page)
  if (!worktreeId) {
    throw new Error('No seeded workspace opened')
  }
  await reset(page)
  await tool(page, 'source-control').click()
  await page.evaluate(async (folderPath) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Desktop state unavailable')
    }
    const group = await window.api.projectGroups.create({
      name: 'Design notes',
      parentPath: folderPath,
      createdFrom: 'folder-scan'
    })
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'Design notes', folderPath },
      { runtimeEnvironmentId: null }
    )
    if (!folder) {
      throw new Error('Could not seed the folder workspace')
    }
    state.setActiveFolderWorkspace(folder.id)
  }, seededRepoPath)
  await expect(tool(page, 'source-control')).toHaveCount(0)
  await expect(tool(page, 'checks')).toHaveCount(0)
  await expect(page.locator('[data-dock-slot="right-bottom"]')).toHaveAttribute(
    'data-dock-tool',
    'files'
  )
  await capture(page, testInfo, 'workspace-folder')
  await switchToWorktree(page, worktreeId)
  await expect(page.locator('[data-dock-slot="right-bottom"]')).toHaveAttribute(
    'data-dock-tool',
    'source-control'
  )
})

test.describe('new profile', () => {
  test.use({ seedTestRepo: false })

  test('opens Worktrees and Avatar without a workspace', async ({ quirkyPage: page }, testInfo) => {
    await waitForSessionReady(page)
    await expect(page.locator('[data-dock-slot]')).toHaveCount(2)
    await expect(
      page
        .locator('[data-dock-tool="worktrees"]')
        .getByRole('button', { name: 'Add project', exact: true })
    ).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value }),
        theme
      )
      await expect
        .poll(() => page.locator('html').evaluate((html) => html.classList.contains('dark')))
        .toBe(theme === 'dark')
      await capture(page, testInfo, `workspace-empty-${theme}`)
    }
  })
})
