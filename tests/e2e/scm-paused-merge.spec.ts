import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  activateGoldenWorktree,
  cleanupGoldenWorktree,
  createGoldenWorktree
} from './helpers/golden-source-control'
import { waitForSessionReady } from './helpers/store'

test('Changes completes a paused merge after the last conflict is staged', async ({
  quirkyPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const primary = createGoldenWorktree(testRepoPath, 'paused-merge')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, primary))
  const incoming = createGoldenWorktree(testRepoPath, 'paused-merge-incoming')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, incoming))
  const relativePath = 'scm-merge-conflict.txt'
  const git = (cwd: string, args: string[]): string =>
    execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe'
    }).trim()
  for (const [fixture, text] of [
    [primary, 'working branch'],
    [incoming, 'incoming branch']
  ] as const) {
    await writeFile(path.join(fixture.worktreePath, relativePath), `${text}\n`)
    git(fixture.worktreePath, ['add', '--', relativePath])
    git(fixture.worktreePath, ['commit', '-qm', text])
  }
  const cwd = primary.worktreePath
  expect(() => git(cwd, ['merge', '--no-edit', incoming.branchName])).toThrow()
  expect(git(cwd, ['rev-parse', 'MERGE_HEAD'])).toBe(
    git(incoming.worktreePath, ['rev-parse', 'HEAD'])
  )
  await writeFile(path.join(cwd, relativePath), 'resolved conflict\n')
  git(cwd, ['add', '--', relativePath])

  await waitForSessionReady(quirkyPage)
  await activateGoldenWorktree(quirkyPage, testRepoPath, primary.worktreePath)
  await quirkyPage.evaluate(() => {
    const state = window.__store?.getState()
    state?.setRightSidebarTab('explorer')
    state?.setRightSidebarOpen(true)
  })
  await quirkyPage
    .getByRole('navigation', { name: 'Right stripe' })
    .getByRole('button', { name: 'Source control', exact: true })
    .click()
  await expect(quirkyPage.getByText('Merge paused', { exact: true })).toBeVisible()
  await quirkyPage.getByRole('button', { name: 'Complete merge' }).click()
  await expect(quirkyPage.getByText('Merge paused', { exact: true })).toHaveCount(0)
  expect(git(cwd, ['rev-parse', 'HEAD^2'])).toBe(git(incoming.worktreePath, ['rev-parse', 'HEAD']))
  expect(git(cwd, ['show', `HEAD:${relativePath}`])).toBe('resolved conflict')
})
