import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  cleanupGoldenWorktree,
  createGoldenWorktree,
  openGoldenSourceControl
} from './helpers/golden-source-control'
import { waitForSessionReady } from './helpers/store'

test('Graph refuses a dirty checkout and an action confirmed against a stale HEAD', async ({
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

  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await writeFile(path.join(cwd, relativePath), 'tracked graph line\n')
  await details.getByRole('button', { name: 'Commit actions' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Revert commit' }).click()
  const revert = quirkyPage.getByRole('dialog', { name: 'Revert commit?' })
  await expect(revert).toContainText(fixture.branchName)
  execFileSync(
    'git',
    [
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'Move HEAD after confirmation'
    ],
    { cwd }
  )
  const newHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
  await revert.getByRole('button', { name: 'Revert commit' }).click()
  await expect(revert.getByRole('alert')).toContainText(/changed|refresh/i)
  expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()).toBe(newHead)
})

test('a branch selected in Changes survives worktree removal', async ({
  quirkyPage,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const fixture = createGoldenWorktree(testRepoPath, 'switch-branch')
  const branch = `${fixture.branchName}-keep`
  registerPostElectronShutdownCleanup(async () => {
    cleanupGoldenWorktree(testRepoPath, fixture)
    execFileSync('git', ['update-ref', '-d', `refs/heads/${branch}`], { cwd: testRepoPath })
  })
  execFileSync('git', ['branch', branch], { cwd: fixture.worktreePath })
  await waitForSessionReady(quirkyPage)
  await openGoldenSourceControl(quirkyPage, testRepoPath, fixture)
  await quirkyPage.getByRole('button', { name: `Switch branch: ${fixture.branchName}` }).click()
  await quirkyPage.getByRole('option', { name: branch, exact: true }).click()
  await expect(quirkyPage.getByRole('button', { name: `Switch branch: ${branch}` })).toBeVisible()
  const result = await quirkyPage.evaluate(async () => {
    const state = window.__store?.getState()
    const id = state?.activeWorktreeId
    if (!state || !id) {
      throw new Error('The branch worktree is not active')
    }
    return state.removeWorktree({ id, executionHostId: 'local' }, true)
  })
  expect(result).toMatchObject({ ok: true })
  await expect.poll(() => existsSync(fixture.worktreePath)).toBe(false)
  expect(
    execFileSync('git', ['branch', '--list', branch], {
      cwd: testRepoPath,
      encoding: 'utf8'
    }).trim()
  ).toBe(branch)
})
