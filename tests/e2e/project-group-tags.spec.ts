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

type Seeded = {
  repoId: string
  projectName: string
  teamId: string
  opsId: string
  folderRowId: string
  worktreeIds: string[]
}

/** The seeded project and its two worktrees in a folder-backed group, beside a second group. */
async function seedGroups(page: Page, folderPath: string): Promise<Seeded> {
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
    const ops = await state.createProjectGroup('Ops', 'local')
    const repo = store.getState().repos[0]
    const folder = await state.createFolderWorkspace(
      { projectGroupId: team.id, name: 'Team notes', folderPath: parentPath },
      { runtimeEnvironmentId: null }
    )
    if (!ops || !repo || !folder || !(await state.moveProjectToGroup(repo, team.id))) {
      throw new Error('seeding the project groups failed')
    }
    state.setGroupBy('repo')
    return {
      repoId: repo.id,
      projectName: repo.displayName,
      teamId: team.id,
      opsId: ops.id,
      folderRowId: `folder:${folder.id}`,
      worktreeIds: store
        .getState()
        .allWorktrees()
        .filter((worktree) => worktree.repoId === repo.id)
        .map((worktree) => worktree.id)
    }
  }, folderPath)
}

/** Opens a header's Tags… popover from its actions menu. */
async function openHeaderTags(page: Page, header: Locator, menuName: string): Promise<Locator> {
  await header.hover()
  await header.getByRole('button', { name: menuName, exact: true }).click()
  await page.getByRole('menuitem', { name: 'Tags…' }).click()
  const search = page.getByRole('textbox', { name: 'Search tags' })
  await expect(search).toBeVisible()
  return search
}

async function createTag(search: Locator, name: string): Promise<void> {
  await search.fill(name)
  await search.press('Enter')
  await expect(search).toHaveValue('')
  await expect(search.page().getByRole('checkbox', { name, exact: true })).toBeChecked()
  await search.press('Escape')
  await expect(search).toHaveCount(0)
}

/** The tags each worktree of the project holds itself, which nothing here may change. */
function directWorktreeTags(page: Page, repoId: string): Promise<string[][]> {
  return page.evaluate(
    (id) =>
      window
        .__store!.getState()
        .allWorktrees()
        .filter((worktree) => worktree.repoId === id)
        .map((worktree) => worktree.tags ?? []),
    repoId
  )
}

function viewOf(tag: string): SavedWorkspaceView {
  return {
    id: `view-${tag}`,
    name: `Only ${tag}`,
    starred: true,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: [tag] },
    activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
    groupBy: 'none',
    sortBy: 'name',
    createdAt: 0
  }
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

test('project and group tags reach every workspace below them and follow a move', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const folderPath = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-group-tags-')))
  registerPostElectronShutdownCleanup(async () =>
    rmSync(folderPath, { recursive: true, force: true })
  )
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await waitForSettledWorktreeRecords(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  const seeded = await seedGroups(page, folderPath)
  expect(seeded.worktreeIds.length).toBeGreaterThan(1)

  const sidebar = page.locator('[data-worktree-sidebar]')
  const project = sidebar.locator(`[data-repo-header-id="${seeded.repoId}"]`)
  const team = sidebar.locator(`[data-project-group-header-id="${seeded.teamId}"]`)
  const ops = sidebar.locator(`[data-project-group-header-id="${seeded.opsId}"]`)
  const projectMenu = `Project actions for ${seeded.projectName}`

  await createTag(await openHeaderTags(page, team, 'Group actions for Team'), 'backend')
  await createTag(await openHeaderTags(page, ops, 'Group actions for Ops'), 'on-call')
  await createTag(await openHeaderTags(page, project, projectMenu), 'service')
  await expect(
    team.locator('[data-tag-chip]').filter({ hasText: 'backend' }).first()
  ).toBeAttached()
  await expect(
    project.locator('[data-tag-chip]').filter({ hasText: 'service' }).first()
  ).toBeAttached()

  const reopened = await openHeaderTags(page, project, projectMenu)
  await expect(page.getByText('From Team', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: /^backend/ })).not.toBeChecked()
  await capture(page, testInfo, 'project-tags-popover')
  await reopened.press('Escape')
  expect((await directWorktreeTags(page, seeded.repoId)).flat()).toEqual([])

  await page.evaluate(() => window.__store!.getState().setGroupBy('tag'))
  await expect(sidebar.getByRole('button', { name: /^backend/ })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: /^service/ })).toBeVisible()
  await capture(page, testInfo, 'sidebar-grouped-by-inherited-tags')

  await page.evaluate(
    (views) => window.__store!.getState().setSavedWorkspaceViews(views),
    [viewOf('backend'), viewOf('on-call'), viewOf('platform')]
  )
  const board = page.locator('[data-workspace-board-sheet]')
  await page.getByRole('button', { name: 'Workspace board', exact: true }).click()
  await expect(board).toBeVisible()
  const expectView = async (tag: string, sidebarIds: string[], boardIds: string[]) => {
    await page.locator(`[data-view-tab="view-${tag}"]`).click()
    const listed = async (rows: Locator, attribute: string): Promise<string[]> =>
      rows.evaluateAll(
        (elements, name) =>
          [...new Set(elements.map((element) => element.getAttribute(name) ?? ''))].sort(),
        attribute
      )
    await expect
      .poll(() => listed(sidebar.locator('[role="option"][data-worktree-id]'), 'data-worktree-id'))
      .toEqual([...sidebarIds].sort())
    await expect
      .poll(() =>
        listed(
          board.locator('[data-workspace-board-worktree-id]'),
          'data-workspace-board-worktree-id'
        )
      )
      .toEqual([...boardIds].sort())
  }
  const worktrees = seeded.worktreeIds
  await expectView('backend', [...worktrees, seeded.folderRowId], worktrees)
  await expectView('on-call', [], [])
  await capture(page, testInfo, 'board-filtered-by-group-tag')

  await page.evaluate(async ({ repoId, opsId }) => {
    const state = window.__store!.getState()
    const repo = state.repos.find((entry) => entry.id === repoId)
    if (!repo || !(await state.moveProjectToGroup(repo, opsId))) {
      throw new Error('moving the project failed')
    }
  }, seeded)
  await expectView('on-call', worktrees, worktrees)
  await expectView('backend', [seeded.folderRowId], [])

  const renamed = await page.evaluate(() =>
    window.api.runtime.call({
      method: 'worktreeTag.update',
      params: { name: 'service', newName: 'platform' }
    })
  )
  expect(renamed).toMatchObject({ ok: true })
  await expectView('platform', worktrees, worktrees)

  await page.evaluate(async (opsId) => {
    if (!(await window.__store!.getState().deleteProjectGroup(opsId))) {
      throw new Error('deleting the group failed')
    }
  }, seeded.opsId)
  await expectView('on-call', [], [])
  await expectView('platform', worktrees, worktrees)
  expect((await directWorktreeTags(page, seeded.repoId)).flat()).toEqual([])
})
