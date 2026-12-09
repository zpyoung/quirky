import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  cleanupGoldenWorktree,
  createGoldenWorktree,
  openGoldenSourceControl
} from './helpers/golden-source-control'
import { waitForSessionReady } from './helpers/store'

test('shows commit files in Git Graph and refuses checkout with local edits', async ({
  quirkyPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'git-graph')
  registerPostElectronShutdownCleanup(async () => cleanupGoldenWorktree(testRepoPath, fixture))
  const cwd = fixture.worktreePath
  const relativePath = 'graph-candidate.txt'
  await writeFile(path.join(cwd, relativePath), 'tracked graph line\n')
  execFileSync('git', ['add', '--', relativePath], { cwd })
  execFileSync(
    'git',
    ['-c', 'commit.gpgSign=false', 'commit', '-qm', 'Add graph checkout fixture'],
    { cwd }
  )
  await writeFile(path.join(cwd, relativePath), 'keep this working edit\n')
  await waitForSessionReady(quirkyPage)
  await openGoldenSourceControl(quirkyPage, testRepoPath, fixture)
  await quirkyPage.getByRole('button', { name: 'More source control actions' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Git Graph' }).click()

  const graph = quirkyPage.getByTestId('git-graph-tab')
  await graph.getByRole('button', { name: /Add graph checkout fixture/ }).click()
  const details = graph.getByRole('region', { name: 'Commit details' })
  await expect(details.getByRole('button', { name: /graph-candidate\.txt/ })).toBeVisible()
  await details.getByRole('button', { name: 'Commit actions' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Check out commit' }).click()
  const confirmation = quirkyPage.getByRole('dialog', { name: 'Check out commit?' })
  await confirmation.getByRole('button', { name: 'Check out commit' }).click()
  await expect(confirmation.getByRole('alert')).toContainText(
    /uncommitted|working tree|local changes/i
  )
  expect(
    execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
  ).toBe(fixture.branchName)
})
