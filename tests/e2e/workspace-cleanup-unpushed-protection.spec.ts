import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { addRepoWithWorkspaces, writeWorkspaceMeta } from './helpers/repo-with-workspaces'
import { waitForSessionReady } from './helpers/store'

const protectedCopy = "Has unpushed commits. Bulk cleanup won't delete this workspace."

test('bulk cleanup locks local-only commits and keeps a pushed checkout that changes after review', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  const { ids, mainId } = await addRepoWithWorkspaces(page, testInfo, 2)
  const [repoPath, pushedPath, unpushedPath] = await page.evaluate(
    (worktreeIds) => {
      const state = window.__store!.getState()
      return worktreeIds.map((id) => {
        const row = state.getKnownWorktreeById(id)
        if (!row) {
          throw new Error(`Scratch checkout unavailable: ${id}`)
        }
        return row.path
      })
    },
    [mainId, ...ids]
  )
  const noHooks = testInfo.outputPath('no-hooks')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', `core.hooksPath=${noHooks}`, '-c', 'commit.gpgSign=false', ...args],
      {
        cwd,
        encoding: 'utf8'
      }
    ).trim()
  const upstream = testInfo.outputPath('scratch-upstream.git')
  git(repoPath, 'clone', '--bare', '.', upstream)
  git(repoPath, 'remote', 'add', 'origin', upstream)
  git(repoPath, 'fetch', 'origin', 'HEAD:refs/remotes/origin/seed')
  const commitLocalOnly = async (cwd: string) => {
    await writeFile(join(cwd, 'local-only.txt'), 'keep this commit\n')
    git(cwd, 'add', 'local-only.txt')
    git(
      cwd,
      '-c',
      'user.name=E2E',
      '-c',
      'user.email=e2e@example.invalid',
      'commit',
      '-qm',
      'local-only'
    )
    return git(cwd, 'rev-parse', 'HEAD')
  }
  const unpushedHead = await commitLocalOnly(unpushedPath)
  git(repoPath, 'branch', 'bulk-local-base', unpushedHead)
  await writeWorkspaceMeta(page, [
    { worktreeId: ids[1], updates: { baseRef: 'refs/heads/bulk-local-base' } }
  ])

  await electronApp.evaluate(({ ipcMain }) => {
    const writes: unknown[] = []
    Object.defineProperty(ipcMain, 'bulkCleanupFixtureWrites', { value: writes })
    ipcMain.removeHandler('worktrees:remove')
    ipcMain.handle('worktrees:remove', (_event, args: unknown) => {
      writes.push(args)
      throw new Error('Scratch fixture refuses destructive IPC')
    })
  })
  await page.evaluate(() => window.__store!.getState().openModal('workspace-cleanup'))

  const capture = async (name: string) => {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    )
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(
        testInfo.outputPath(`workspace-cleanup-${name}.png`),
        Buffer.from(data, 'base64')
      )
    } finally {
      await cdp.detach()
    }
  }

  const browser = page.getByRole('dialog', { name: 'Review workspaces' })
  await browser.getByRole('textbox', { name: 'Search workspaces' }).fill('repo-with-workspaces')
  await browser.getByRole('tab', { name: /Can't delete/ }).click()
  const protectionNotice = browser.getByText(protectedCopy, { exact: true })
  await expect(protectionNotice).toHaveCount(1)
  await expect(protectionNotice).toBeVisible()
  await expect(
    browser.locator('[data-workspace-cleanup-row-name]').filter({ hasText: /^workspace-1$/ })
  ).toBeVisible()
  await expect(browser.getByRole('checkbox', { name: /Select workspace-1/ })).toHaveCount(0)
  await capture('protected')

  await browser.getByRole('tab', { name: /Nothing local/ }).click()
  await expect(browser.getByRole('checkbox', { name: /Select workspace-0/ })).toBeVisible()
  await browser.getByRole('checkbox', { name: /Select all 1/ }).click()
  await browser.getByRole('button', { name: 'Delete 1 workspace', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: 'Delete 1 workspace?' })
  await expect(confirmation.getByText('workspace-0', { exact: true })).toBeVisible()
  await expect(confirmation.getByText('workspace-1', { exact: true })).toHaveCount(0)
  const deletePermanently = confirmation.getByRole('button', { name: 'Delete permanently' })
  await expect(deletePermanently).toBeEnabled()
  await capture('pushed-confirmation')

  const lateHead = await commitLocalOnly(pushedPath)
  await deletePermanently.click()
  const result = page.getByRole('dialog', { name: 'Deleted 0 of 1 workspace' })
  await expect(
    result.getByText('This workspace has unpushed commits. Bulk cleanup left it in place.', {
      exact: true
    })
  ).toBeVisible()
  await expect(result.getByRole('button', { name: 'Delete anyway' })).toHaveCount(0)
  await capture('late-refusal')

  const writes = await electronApp.evaluate(({ ipcMain }) =>
    'bulkCleanupFixtureWrites' in ipcMain ? ipcMain.bulkCleanupFixtureWrites : null
  )
  expect(writes).toEqual([])
  expect(git(unpushedPath, 'rev-parse', 'HEAD')).toBe(unpushedHead)
  expect(git(pushedPath, 'rev-parse', 'HEAD')).toBe(lateHead)
  expect(await readFile(join(pushedPath, 'local-only.txt'), 'utf8')).toBe('keep this commit\n')
})
