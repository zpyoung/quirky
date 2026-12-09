import { realpathSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  cleanupGoldenWorktree,
  createGoldenWorktree,
  GOLDEN_ADDED_LINE,
  GOLDEN_CHANGED_PATH,
  GOLDEN_REMOVED_LINE,
  openGoldenSourceControl,
  seedGoldenSourceEdit
} from './helpers/golden-source-control'
import { waitForSessionReady } from './helpers/store'

test('@golden opens an unstaged file diff from Source Control', async ({
  quirkyPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'open-diff')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  seedGoldenSourceEdit(fixture.worktreePath)

  await waitForSessionReady(quirkyPage)
  await openGoldenSourceControl(quirkyPage, testRepoPath, fixture)

  await quirkyPage.getByRole('button', { name: 'Change scope: All changes' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Uncommitted' }).click()
  await expect(quirkyPage.getByRole('button', { name: 'Change scope: Uncommitted' })).toBeVisible()

  const filterButton = quirkyPage.getByTestId('source-control-filter-toggle')
  await filterButton.click()
  const filter = quirkyPage.getByTestId('source-control-filter-input')
  await expect(filter).toBeFocused()
  await filter.fill('does-not-match')
  await expect(quirkyPage.getByText('No matching files', { exact: true })).toBeVisible()
  await filter.fill(path.basename(GOLDEN_CHANGED_PATH))
  await filter.press('Escape')
  await expect(filterButton).toBeFocused()

  const changedFile = quirkyPage
    .locator('[data-testid="source-control-entry"]')
    .filter({ hasText: path.basename(GOLDEN_CHANGED_PATH) })
  await expect(changedFile).toBeVisible({ timeout: 15_000 })
  await changedFile.click()

  await expect(quirkyPage.locator('.monaco-diff-editor')).toBeVisible({ timeout: 20_000 })
  await expect(
    quirkyPage
      .locator('.original-in-monaco-diff-editor .view-line')
      .filter({ hasText: GOLDEN_REMOVED_LINE })
  ).toBeVisible()
  await expect(
    quirkyPage
      .locator('.modified-in-monaco-diff-editor .view-line')
      .filter({ hasText: GOLDEN_ADDED_LINE })
  ).toBeVisible()
  await expect(quirkyPage.locator('.editor-header-path').first()).toHaveAttribute(
    'title',
    `${realpathSync(path.join(fixture.worktreePath, GOLDEN_CHANGED_PATH)).replaceAll('\\', '/')} (diff)`
  )

  const probe = quirkyPage.getByRole('button', { name: /Source Control/ })
  await probe.focus()
  await expect(probe).toBeFocused()
})
