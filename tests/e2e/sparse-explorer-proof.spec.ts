import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { runProcess } from '@quirky/process-host'
import { test as base, expect } from './helpers/quirky-app'
import { openFileExplorer, openFileExplorerSearch } from './helpers/file-explorer'
import {
  waitForActiveWorktree,
  waitForSessionReady,
  waitForSettledWorktreeRecords
} from './helpers/store'

async function git(cwd: string, args: string[]): Promise<void> {
  const result = await runProcess({ program: 'git', args, cwd })
  if (result.code !== 0) {
    throw new Error(result.stderr)
  }
}

const test = base.extend({
  minimumSeededWorktreeCount: 1,
  seededRepoPath: async ({ testRepoPath }, provideFixture) => {
    const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'quirky-sparse-proof-'))
    const sparseRepo = path.join(fixtureRoot, 'repo')
    await git(fixtureRoot, ['clone', '--local', testRepoPath, sparseRepo])
    await git(sparseRepo, ['config', 'user.email', 'sparse-proof@example.invalid'])
    await git(sparseRepo, ['config', 'user.name', 'Sparse proof'])
    for (const [name, content] of [
      ['omitted/private.txt', 'sparse-proof-marker omitted\n'],
      ['apps/web/src/App.tsx', 'export const App = () => "sparse-proof-marker Web app"\n'],
      ['apps/web/package.json', '{"name":"web-app"}\n'],
      ['packages/ui/src/Button.tsx', 'export const Button = () => "sparse-proof-marker Button"\n']
    ]) {
      const file = path.join(sparseRepo, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
    await git(sparseRepo, ['add', '.'])
    await git(sparseRepo, ['commit', '-m', 'Sparse fixture'])
    await git(sparseRepo, ['sparse-checkout', 'init', '--cone'])
    await git(sparseRepo, ['sparse-checkout', 'set', '--', 'apps/web'])
    expect(existsSync(path.join(sparseRepo, 'omitted', 'private.txt'))).toBe(false)
    try {
      await provideFixture(sparseRepo)
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  }
})

test('sparse explorer defaults and outside reveal', async ({ quirkyPage }, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await waitForSettledWorktreeRecords(quirkyPage)
  const activeWorkspace = await quirkyPage.evaluate(() => {
    const s = window.__store!.getState()
    const w = Object.values(s.worktreesByRepo)
      .flat()
      .find((w) => w.id === s.activeWorktreeId)!
    return { id: w.id, path: w.path, repoId: w.repoId }
  })
  const workspace = {
    ...activeWorkspace,
    appsPath: path.join(activeWorkspace.path, 'apps'),
    packagesPath: path.join(activeWorkspace.path, 'packages'),
    readmePath: path.join(activeWorkspace.path, 'README.md')
  }
  await quirkyPage.setViewportSize({ width: 1440, height: 960 })
  // persisted, because any worktree refresh replaces directories set only in the store
  const saveSparseDirectories = async (directories: string[]): Promise<void> => {
    await quirkyPage.evaluate(
      async ({ worktreeId, directories }) => {
        await window.__store!.getState().updateWorktreeMeta(worktreeId, {
          sparseDirectories: directories
        })
      },
      { worktreeId: workspace.id, directories }
    )
  }
  await saveSparseDirectories(['apps/web'])
  await quirkyPage.evaluate(
    ({ workspace }) => {
      window.__store!.setState({
        rightSidebarWidth: 430,
        explorerDisplayRootByWorktree: {},
        expandedDirs: {
          [workspace.id]: new Set([workspace.appsPath, workspace.packagesPath])
        }
      })
    },
    { workspace }
  )
  const board = quirkyPage.getByRole('button', { name: 'Workspace board', exact: true })
  await board.click()
  const sheetLeft = async () =>
    (await quirkyPage.locator('[data-workspace-board-sheet]').boundingBox())?.x ?? 0
  const sidebarRight = await quirkyPage
    .locator('[data-dock-tool="worktrees"], [data-worktree-sidebar]')
    .first()
    .evaluate((sidebar) => sidebar.getBoundingClientRect().right)
  // The board opens beside the sidebar, so the button that opened it can close it.
  await expect.poll(sheetLeft).toBeGreaterThanOrEqual(sidebarRight)
  await board.click()
  await expect(quirkyPage.locator('[data-workspace-board-sheet]')).toHaveCount(0)
  await openFileExplorer(quirkyPage)
  const picker = quirkyPage.getByRole('button', { name: 'Explorer root', exact: true })
  await expect(picker).toContainText('apps/web')
  const rows = quirkyPage.locator('[data-file-explorer-row]')
  await expect(rows.filter({ hasText: 'package.json' })).toBeVisible()
  const proofDir = process.env.QUIRKY_SPARSE_PROOF_DIR
  const capture = async (name: string) => {
    const file = proofDir
      ? path.resolve(proofDir, `${name}.png`)
      : testInfo.outputPath(`${name}.png`)
    mkdirSync(path.dirname(file), { recursive: true })
    await quirkyPage.mouse.move(700, 500)
    await expect(
      quirkyPage.getByRole('tooltip').filter({ hasText: 'Workspace board moved to the bottom bar' })
    ).toBeHidden({ timeout: 20000 })
    await quirkyPage.screenshot({ path: file, animations: 'disabled' })
    await testInfo.attach(name, { path: file, contentType: 'image/png' })
  }
  await capture('single-folder')
  await git(workspace.path, ['sparse-checkout', 'set', '--', 'apps/web', 'packages/ui'])
  await saveSparseDirectories(['apps/web', 'packages/ui'])
  await quirkyPage.evaluate(() => window.__store!.setState({ explorerDisplayRootByWorktree: {} }))
  const baseline = process.env.QUIRKY_SPARSE_PROOF_BASELINE === '1'
  await expect(picker).toContainText(baseline ? 'apps/web' : 'Repository root')
  if (!baseline) {
    await expect(rows.filter({ hasText: 'README.md' })).toBeVisible()
    await expect(rows.filter({ hasText: 'apps' })).toBeVisible()
    await expect(rows.filter({ hasText: 'packages' })).toBeVisible()
  }
  await capture('multiple-folders')
  await picker.click()
  await quirkyPage.getByRole('menuitemradio', { name: 'apps/web', exact: true }).click()
  await expect(picker).toContainText('apps/web')
  await quirkyPage.evaluate(
    ({ workspace }) => {
      window.__store!.getState().revealInExplorer(workspace.id, workspace.readmePath)
    },
    { workspace }
  )
  await expect(picker).toContainText(baseline ? 'Full repo root' : 'Repository root')
  await expect(rows.filter({ hasText: 'README.md' })).toBeVisible()
  await quirkyPage.keyboard.press('Escape')
  await capture('outside-reveal')
  if (!baseline) {
    await quirkyPage.getByRole('button', { name: 'Back to apps/web', exact: true }).click()
    await expect(picker).toContainText('apps/web')
    await expect(rows.filter({ hasText: 'README.md' })).toHaveCount(0)
    await capture('returned-to-folder')
    await quirkyPage.getByRole('button', { name: 'Repository root', exact: true }).click()
    await expect(picker).toContainText('Repository root')
    await picker.click()
    await quirkyPage.getByRole('menuitemradio', { name: 'apps/web', exact: true }).click()
    await expect(picker).toContainText('apps/web')
    const searchInput = await openFileExplorerSearch(quirkyPage)
    await searchInput.fill('sparse-proof-marker')
    // enter acts on the highlighted row, and none is highlighted while file names are still loading
    await expect(
      quirkyPage.getByRole('option', { name: 'Search text for "sparse-proof-marker"' })
    ).toHaveAttribute('aria-selected', 'true')
    await searchInput.press('Enter')
    await expect(quirkyPage.getByText('App.tsx', { exact: true })).toBeVisible()
    await expect(quirkyPage.getByText('Button.tsx', { exact: true })).toBeVisible()
    await expect(quirkyPage.getByText('private.txt', { exact: true })).toHaveCount(0)
    await capture('content-search')
    await searchInput.fill('')
    await expect(picker).toContainText('apps/web')
    await picker.click()
    await quirkyPage.getByRole('menuitemradio', { name: 'packages/ui', exact: true }).click()
    await expect(picker).toContainText('packages/ui')
    await expect(
      quirkyPage.getByRole('button', { name: 'Back to apps/web', exact: true })
    ).toHaveCount(0)
    await quirkyPage.evaluate(async () => {
      await window.__store!.getState().updateSettingsOrThrow({ theme: 'dark' })
    })
    await expect(quirkyPage.locator('html')).toHaveClass(/dark/)
    await quirkyPage.keyboard.press('Escape')
    await capture('saved-choice-dark')
    await quirkyPage.getByRole('button', { name: 'About sparse checkout scope' }).click()
    await capture('scope-details')
    await quirkyPage.keyboard.press('Escape')
    await quirkyPage.evaluate(() => window.__store!.setState({ rightSidebarWidth: 220 }))
    await capture('narrow-explorer')
    await picker.click()
    await capture('root-menu')
    await quirkyPage.keyboard.press('Escape')
    await quirkyPage.evaluate(() => window.__store!.setState({ rightSidebarWidth: 430 }))
    await git(workspace.path, ['sparse-checkout', 'disable'])
    expect(existsSync(path.join(workspace.path, 'omitted', 'private.txt'))).toBe(true)
    await quirkyPage.evaluate(
      ({ workspace }) => {
        const store = window.__store!
        const s = store.getState()
        store.setState({
          worktreesByRepo: {
            ...s.worktreesByRepo,
            [workspace.repoId]: s.worktreesByRepo[workspace.repoId].map((w) =>
              w.id === workspace.id ? { ...w, isSparse: false, sparseDirectories: [] } : w
            )
          }
        })
      },
      { workspace }
    )
    await expect(picker).toHaveCount(0)
    await expect(rows.filter({ hasText: 'README.md' })).toBeVisible()
    await capture('ordinary-workspace')
  }
})
