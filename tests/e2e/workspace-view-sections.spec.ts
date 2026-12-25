import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../src/shared/fork-workspace-view-filters/workspace-view-activity-filters'
import type { ProjectGroup } from '../../src/shared/project-group-types'
import { NO_WORKSPACE_ROW_FILTERS } from '../../src/shared/workspace-view/workspace-row-filters'
import type { SavedWorkspaceView } from '../../src/shared/workspace-view/workspace-view-ui'
import { test, expect } from './helpers/quirky-app'
import {
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords
} from './helpers/store'

test.use({ quirkyAppExtraEnv: { QUIRKY_BACKGROUND_LAUNCH: '1' } })

function viewOf(tag: string, name: string): SavedWorkspaceView {
  return {
    id: `view-${tag}`,
    name,
    starred: true,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: [tag] },
    activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
    groupBy: 'none',
    sortBy: 'name',
    createdAt: 0
  }
}

/** The seeded project and a folder workspace in one hand-made group, listed by project. */
async function seedGroup(page: Page, folderPath: string) {
  return page.evaluate(async (parentPath) => {
    const store = window.__store!
    const state = store.getState()
    state.setSidebarOpen(true)
    state.setShowSleepingWorkspaces(true)
    state.setHideDefaultBranchWorkspace(false)
    store.setState({ workspaceActivityWindow: 'all' })
    const reply = await window.api.runtime.call({
      method: 'projectGroup.create',
      params: { name: 'Team', parentPath, createdFrom: 'folder-scan' }
    })
    const team = (reply as { result: { group: ProjectGroup } }).result.group
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const repo = store.getState().repos[0]
    const folder = await state.createFolderWorkspace(
      { projectGroupId: team.id, name: 'Team notes', folderPath: parentPath },
      { runtimeEnvironmentId: null }
    )
    if (!repo || !folder || !(await state.moveProjectToGroup(repo, team.id))) {
      throw new Error('seeding the project group failed')
    }
    state.setGroupBy('repo')
    state.setSortBy('name')
    const worktree = store
      .getState()
      .allWorktrees()
      .find((entry) => entry.branch.endsWith('/e2e-secondary'))
    if (!worktree) {
      throw new Error('expected the seeded secondary worktree')
    }
    return { worktreeId: worktree.id, folderId: `folder:${folder.id}` }
  }, folderPath)
}

/** Edits a workspace's tags on its host, as the Tags popover does. */
async function editTags(
  page: Page,
  worktreeId: string,
  edit: { tags: string[]; addTags?: string[]; removeTags?: string[] }
): Promise<void> {
  const result = await page.evaluate(
    ({ id, updates }) => window.__store!.getState().updateWorktreeMeta(id, updates),
    { id: worktreeId, updates: edit }
  )
  expect(result).toMatchObject({ ok: true })
}

/** Where every workspace was put by hand: no section may change any of it. */
function storedPlacement(page: Page) {
  return page.evaluate(() => {
    const state = window.__store!.getState()
    return {
      projects: state.repos.map((repo) => [repo.id, repo.projectGroupId, repo.projectGroupOrder]),
      worktrees: state
        .allWorktrees()
        .map((worktree) => [worktree.id, worktree.projectGroupId, worktree.manualOrder]),
      folders: state.folderWorkspaces.map((folder) => [
        folder.id,
        folder.projectGroupId,
        folder.manualOrder
      ])
    }
  })
}

function rowIds(rows: Locator): Promise<string[]> {
  return rows.evaluateAll((elements) =>
    elements
      .map((element) => ({
        id: element.getAttribute('data-worktree-id') ?? '',
        top: element.getBoundingClientRect().top
      }))
      .sort((left, right) => left.top - right.top)
      .map((row) => row.id)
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

test('saved views fill their sections on All while every workspace keeps its place', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const folderPath = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-view-sections-')))
  registerPostElectronShutdownCleanup(async () =>
    rmSync(folderPath, { recursive: true, force: true })
  )
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await waitForSettledWorktreeRecords(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const { worktreeId, folderId } = await seedGroup(page, folderPath)
  await page.evaluate(
    (views) => window.__store!.getState().setSavedWorkspaceViews(views),
    [viewOf('urgent', 'Urgent work'), viewOf('release', 'Release work')]
  )

  const sidebar = page.locator('[data-worktree-sidebar]')
  const rows = sidebar.locator('[role="option"][data-worktree-row-key]')
  const ownRows = sidebar.locator(
    '[role="option"][data-worktree-row-key]:not([data-worktree-row-key*="view-section:"])'
  )
  const sectionRows = (viewId: string): Locator =>
    sidebar.locator(`[role="option"][data-worktree-row-key*="view-section:${viewId}"]`)
  const header = (viewId: string): Locator =>
    sidebar.locator(`[data-worktree-virtual-row-key="hdr:view-section:${viewId}"]`)
  const note = (viewId: string): Locator => header(viewId).locator('[data-view-section-note]')
  const expectSection = async (viewId: string, ids: string[]): Promise<void> => {
    await expect(header(viewId)).toBeVisible()
    await expect.poll(() => rowIds(sectionRows(viewId))).toEqual(ids)
  }

  await expect(ownRows.filter({ hasText: 'Team notes' })).toHaveCount(1)
  const ownOrder = await rowIds(ownRows)
  expect(ownOrder).toEqual(expect.arrayContaining([worktreeId, folderId]))
  const placement = await storedPlacement(page)
  const expectNothingMoved = async (): Promise<void> => {
    await expect.poll(() => rowIds(ownRows)).toEqual(ownOrder)
    expect(await storedPlacement(page)).toEqual(placement)
  }

  const both = ['urgent', 'release']
  await editTags(page, worktreeId, { tags: both, addTags: both })
  await editTags(page, folderId, { tags: ['urgent'], addTags: ['urgent'] })
  for (const viewId of ['view-urgent', 'view-release']) {
    await page.locator(`[data-view-tab="${viewId}"]`).click()
    await page.getByRole('button', { name: 'More views', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Show as a section on All' }).click()
  }
  await page.locator('[data-view-tab="all"]').click()
  await expectSection('view-urgent', [worktreeId, folderId])
  await expectSection('view-release', [worktreeId])
  await expect(note('view-urgent')).toHaveCount(0)
  await expectNothingMoved()
  await capture(page, testInfo, 'view-sections-overlap')

  await header('view-urgent')
    .getByRole('button', { name: /^Urgent work/ })
    .click()
  await expect(sectionRows('view-urgent')).toHaveCount(0)
  await expectNothingMoved()
  await header('view-urgent')
    .getByRole('button', { name: /^Urgent work/ })
    .click()
  await expectSection('view-urgent', [worktreeId, folderId])

  await editTags(page, worktreeId, { tags: ['release'], removeTags: ['urgent'] })
  await expectSection('view-urgent', [folderId])
  await expectSection('view-release', [worktreeId])
  await editTags(page, folderId, { tags: [], removeTags: ['urgent'] })
  await expect(note('view-urgent')).toHaveText('No matches')
  await expectSection('view-urgent', [])
  await expectNothingMoved()
  await capture(page, testInfo, 'view-sections-empty')

  await editTags(page, worktreeId, { tags: both, addTags: ['urgent'] })
  await expectSection('view-urgent', [worktreeId])

  const deleted = await page.evaluate(() =>
    window.api.runtime.call({ method: 'worktreeTag.delete', params: { name: 'release' } })
  )
  expect(deleted).toMatchObject({ ok: true })
  await expect(note('view-release')).toHaveText('Tag deleted: release')
  await expectSection('view-release', [])

  await page.locator('[data-view-tab="view-urgent"]').click()
  await expect(rows).toHaveCount(1)
  await page.getByRole('button', { name: 'More views', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Delete view' }).click()
  await expect(note('view-urgent')).toHaveText('View deleted')
  await expect(header('view-urgent')).toContainText('Urgent work')
  await expectSection('view-urgent', [])
  await expectNothingMoved()
  await capture(page, testInfo, 'view-sections-deleted')

  for (const [viewId, name] of [
    ['view-urgent', 'Urgent work'],
    ['view-release', 'Release work']
  ]) {
    await header(viewId).hover()
    await header(viewId)
      .getByRole('button', { name: `Section actions for ${name}`, exact: true })
      .click()
    await page.getByRole('menuitem', { name: 'Remove section' }).click()
    await expect(header(viewId)).toHaveCount(0)
  }
  await expectNothingMoved()
})
