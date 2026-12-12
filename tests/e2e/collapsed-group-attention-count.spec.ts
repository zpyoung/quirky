import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const tempRoots: string[] = []

test.afterAll(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function seedGroupNeedingYou(page: Page, folderPath: string): Promise<string> {
  return page.evaluate(async (folder) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('window.__store is not available')
    }
    state.setActiveView('terminal')
    state.setSidebarOpen(true)
    state.setGroupBy('repo')
    const group = await window.api.projectGroups.create({
      name: 'Attention group',
      parentPath: folder,
      createdFrom: 'folder-scan'
    })
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folderWorkspace = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'Needs you folder', folderPath: folder },
      { runtimeEnvironmentId: null }
    )
    if (!folderWorkspace) {
      throw new Error('Could not seed the folder workspace')
    }
    window.__store?.setState((current) => ({
      folderWorkspaces: current.folderWorkspaces.map((candidate) =>
        candidate.id === folderWorkspace.id ? { ...candidate, isUnread: true } : candidate
      )
    }))
    return group.id
  }, folderPath)
}

async function expectCountClearOfActions(header: Locator, mode: string): Promise<void> {
  const count = header.locator('[data-folded-attention]')
  const actions = header.locator('[data-repo-header-actions]')
  await expect(count, `${mode}: attention count`).toBeVisible()
  await expect(actions, `${mode}: actions revealed`).toHaveCSS('opacity', '1')
  const countBox = await count.boundingBox()
  const actionsBox = await actions.boundingBox()
  if (!countBox || !actionsBox) {
    throw new Error(`${mode}: count or actions have no box`)
  }
  expect(countBox.width, `${mode}: count keeps its width`).toBeGreaterThanOrEqual(16)
  expect(
    countBox.x + countBox.width,
    `${mode}: count ends left of the actions`
  ).toBeLessThanOrEqual(actionsBox.x + 0.5)
  expect(await actions.getByRole('button').count(), `${mode}: actions stay`).toBeGreaterThanOrEqual(
    2
  )
  await expect(header.locator('[data-repo-header-collapse-affordance]')).toHaveCount(1)
}

for (const sidebarWidth of [340, 240]) {
  test(`a collapsed group's attention count stays clear of its hover actions at ${sidebarWidth}px`, async ({
    quirkyPage: page
  }) => {
    const folderPath = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-group-count-')))
    tempRoots.push(folderPath)
    await page.setViewportSize({ width: 1280, height: 900 })
    await waitForSessionReady(page)
    await page.evaluate(async (width) => {
      await window.api.ui.set({ sidebarWidth: width })
    }, sidebarWidth)
    await page.reload()
    await waitForSessionReady(page)

    const groupId = await seedGroupNeedingYou(page, folderPath)
    const header = page.locator(
      `[data-worktree-sidebar] [data-project-group-header-id="${groupId}"]`
    )
    await expect(header).toBeVisible()
    if ((await header.getAttribute('aria-expanded')) === 'true') {
      await header.click()
    }
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    try {
      await expect
        .poll(
          async () => {
            await page.evaluate((id) => {
              window.__store?.setState((current) => ({
                folderWorkspaces: current.folderWorkspaces.map((candidate) =>
                  candidate.projectGroupId === id ? { ...candidate, isUnread: true } : candidate
                )
              }))
            }, groupId)
            return header.locator('[data-folded-attention]').count()
          },
          { timeout: 15_000 }
        )
        .toBe(1)
    } catch (error) {
      const dump = await page.evaluate((id) => {
        const state = window.__store?.getState()
        return {
          folders: state?.folderWorkspaces
            .filter((candidate) => candidate.projectGroupId === id)
            .map((candidate) => ({ unread: candidate.isUnread, source: candidate.unreadSource })),
          headerText: document.querySelector(`[data-project-group-header-id="${id}"]`)?.textContent
        }
      }, groupId)
      throw new Error(`no attention count: ${JSON.stringify(dump)}`, { cause: error })
    }

    await header.hover()
    await expectCountClearOfActions(header, 'pointer hover')

    await page.mouse.move(640, 880)
    await expect(header.locator('[data-repo-header-actions]')).toHaveCSS('opacity', '0')
    await header.focus()
    await page.keyboard.press('Tab')
    await expectCountClearOfActions(header, 'keyboard focus')
  })
}
