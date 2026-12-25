import { writeFileSync } from 'node:fs'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../src/shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from '../../src/shared/workspace-view/workspace-row-filters'
import type { SavedWorkspaceView } from '../../src/shared/workspace-view/workspace-view-ui'
import { test, expect } from './helpers/quirky-app'
import {
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords
} from './helpers/store'

test.use({ quirkyAppExtraEnv: { QUIRKY_BACKGROUND_LAUNCH: '1' } })

const SERVER_VIEW: SavedWorkspaceView = {
  id: 'view-server',
  name: 'Server work',
  starred: true,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['backend'] },
  activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  groupBy: 'none',
  sortBy: 'name',
  createdAt: 0
}

/** Tags the two seeded workspaces on their host, and pins the one with several tags. */
async function tagWorkspaces(page: Page): Promise<{ server: string; docs: string }> {
  return page.evaluate(async () => {
    const store = window.__store!
    const state = store.getState()
    state.setShowSleepingWorkspaces(true)
    state.setHideDefaultBranchWorkspace(false)
    store.setState({ workspaceActivityWindow: 'all' })
    const worktrees = state.allWorktrees()
    const server = worktrees.find((entry) => entry.branch.endsWith('/e2e-secondary'))
    const docs = worktrees.find((entry) => entry.id !== server?.id)
    if (!server || !docs) {
      throw new Error('expected the two seeded e2e workspaces')
    }
    const serverTags = ['Backend', 'Needs security review', 'Payments platform']
    const serverUpdate = { tags: serverTags, addTags: serverTags, isPinned: true }
    const docsUpdate = { tags: ['Docs'], addTags: ['Docs'] }
    const results = [
      await state.updateWorktreeMeta(server.id, serverUpdate),
      await state.updateWorktreeMeta(docs.id, docsUpdate)
    ]
    if (results.some((result) => !result.ok)) {
      throw new Error('tagging a seeded workspace failed')
    }
    return { server: server.id, docs: docs.id }
  })
}

async function setSavedViews(page: Page, views: SavedWorkspaceView[]): Promise<void> {
  await page.evaluate((next) => window.__store!.getState().setSavedWorkspaceViews(next), views)
}

function listedIds(rows: Locator, attribute: string): Promise<string[]> {
  return rows.evaluateAll(
    (elements, name) =>
      [...new Set(elements.map((element) => element.getAttribute(name) ?? ''))].sort(),
    attribute
  )
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  const screenshot = await cdp.send('Page.captureScreenshot')
  const path = testInfo.outputPath(`${name}.png`)
  writeFileSync(path, Buffer.from(screenshot.data, 'base64'))
  await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' })
  await cdp.detach()
}

test('the board shows tag chips and follows the active saved view', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await waitForSettledWorktreeRecords(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const { server, docs } = await tagWorkspaces(page)
  await setSavedViews(page, [SERVER_VIEW])

  const board = page.locator('[data-workspace-board-sheet]')
  const viewBadge = board.locator('[data-workspace-board-view]')
  const expectBoardAndSidebar = async (...ids: string[]): Promise<void> => {
    const expected = [...ids].sort()
    await expect
      .poll(() =>
        listedIds(
          board.locator('[data-workspace-board-worktree-id]'),
          'data-workspace-board-worktree-id'
        )
      )
      .toEqual(expected)
    await expect
      .poll(() =>
        listedIds(
          page.locator('[data-worktree-sidebar] [role="option"][data-worktree-id]'),
          'data-worktree-id'
        )
      )
      .toEqual(expected)
  }

  await page.getByRole('button', { name: 'Workspace board', exact: true }).click()
  await expect(board).toBeVisible()
  await expect(viewBadge).toHaveCount(0)
  await expectBoardAndSidebar(server, docs)

  const card = board.locator(`[data-workspace-board-worktree-id="${server}"]`)
  const chips = card.locator('[data-tag-chip-row]')
  await expect(
    chips.locator('[data-tag-chip]').filter({ hasText: 'Backend', visible: true })
  ).toBeVisible()
  const cardBox = await card.boundingBox()
  const chipsBox = await chips.boundingBox()
  const pinBox = await card.getByLabel('Pinned', { exact: true }).first().boundingBox()
  if (!cardBox || !chipsBox || !pinBox) {
    throw new Error('the tagged card, its chips and its pin must be laid out')
  }
  expect(chipsBox.x).toBeGreaterThanOrEqual(cardBox.x)
  expect(chipsBox.y + chipsBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height)
  expect(chipsBox.x + chipsBox.width).toBeLessThanOrEqual(pinBox.x)
  await capture(page, testInfo, 'workspace-board-tag-chips')

  await page.locator(`[data-view-tab="${SERVER_VIEW.id}"]`).click()
  await expect(viewBadge).toHaveText('View: Server work')
  await expectBoardAndSidebar(server)
  await capture(page, testInfo, 'workspace-board-saved-view')

  await board.getByRole('button', { name: /^Edit filters/ }).click()
  await page.getByRole('menuitem', { name: /^Tags/ }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Docs' }).click()
  await expect(viewBadge.getByLabel('Unsaved changes')).toBeVisible()
  await expectBoardAndSidebar(server, docs)
  await capture(page, testInfo, 'workspace-board-unsaved-view')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: /^Tags/ })).toHaveCount(0)
  await board.getByRole('button', { name: 'Revert', exact: true }).click()
  await expectBoardAndSidebar(server)

  await setSavedViews(page, [{ ...SERVER_VIEW, name: 'API work' }])
  await expect(viewBadge).toHaveText('View: API work')
  await expectBoardAndSidebar(server)

  await board.getByRole('button', { name: 'Remove tag filter Backend' }).click()
  await expectBoardAndSidebar(server, docs)
  await board.getByRole('button', { name: 'Save as new', exact: true }).click()
  const saveDialog = page.getByRole('dialog', { name: 'Save view' })
  await saveDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(saveDialog).toHaveCount(0)
  await expect(board).toBeVisible()

  await setSavedViews(page, [])
  await expect(viewBadge).toHaveCount(0)
  await expectBoardAndSidebar(server, docs)
})
