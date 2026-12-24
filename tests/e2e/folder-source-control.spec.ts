import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type { ProjectGroup } from '../../src/shared/project-group-types'

test.use({ seedTestRepo: false })

test('Source Control discovers two repositories and opens their graph in the folder workspace', async ({
  quirkyPage,
  registerPostElectronShutdownCleanup
}) => {
  const folderPath = await realpath(await mkdtemp(path.join(os.tmpdir(), 'quirky-folder-scm-')))
  registerPostElectronShutdownCleanup(() => rm(folderPath, { recursive: true, force: true }))
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(async (folderPath) => {
    const store = window.__store
    if (!store) {
      throw new Error('Store unavailable')
    }
    const group = await window.api.runtime
      .call({
        method: 'projectGroup.create',
        params: {
          name: 'SCM folder',
          parentPath: folderPath,
          createdFrom: 'folder-scan'
        }
      })
      .then((reply) => (reply as { result: { group: ProjectGroup } }).result.group)
    await store.getState().fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await store
      .getState()
      .createFolderWorkspace(
        { projectGroupId: group.id, name: 'SCM folder', folderPath },
        { runtimeEnvironmentId: null }
      )
    if (!folder) {
      throw new Error('Could not register folder workspace')
    }
    const state = store.getState()
    state.setActiveFolderWorkspace(folder.id)
    state.setRightSidebarOpen(true)
  }, folderPath)
  await quirkyPage
    .locator('[data-rail-stripe="left"]')
    .getByRole('button', { name: 'More', exact: true })
    .click()
  await quirkyPage.getByRole('menuitemcheckbox', { name: 'Source Control', exact: true }).click()
  await quirkyPage.locator('[data-rail-tool="folder-source-control"]').click()
  const panel = quirkyPage.getByRole('region', { name: 'Folder Source Control' })
  await expect(panel.getByText('No Git repositories or attached worktrees.')).toBeVisible()
  for (const name of ['alpha', 'beta']) {
    const cwd = path.join(folderPath, name)
    await mkdir(cwd)
    execFileSync('git', ['init', '-q'], { cwd })
    await writeFile(path.join(cwd, 'tracked.txt'), name)
    execFileSync('git', ['add', '--', 'tracked.txt'], { cwd })
    execFileSync(
      'git',
      [
        '-c',
        `user.name=Folder author ${name}`,
        '-c',
        'user.email=folder@example.com',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '-qm',
        `Add ${name} fixture`
      ],
      { cwd }
    )
  }
  await panel.getByRole('button', { name: 'Refresh repositories' }).click()
  const cards = panel.getByTestId('folder-source-control-repository')
  await expect(cards).toHaveCount(2)
  await cards
    .filter({ hasText: 'alpha' })
    .getByRole('button', { name: /Git Graph/ })
    .click()
  const graph = quirkyPage.getByTestId('git-graph-tab')
  await expect(graph.getByRole('button', { name: /Add alpha fixture/ })).toBeVisible()
  await expect(graph.getByRole('button', { name: /Add beta fixture/ })).toHaveCount(0)
  expect(await quirkyPage.evaluate(() => window.__store?.getState().activeWorktreeId)).toMatch(
    /^folder:/
  )
  await quirkyPage.evaluate(
    (filePath) => {
      const state = window.__store?.getState()
      if (!state?.activeWorktreeId) {
        throw new Error('Folder workspace is not active')
      }
      state.openFile({
        filePath,
        relativePath: 'alpha/tracked.txt',
        worktreeId: state.activeWorktreeId,
        language: 'plaintext',
        mode: 'edit'
      })
    },
    path.join(folderPath, 'alpha', 'tracked.txt')
  )
  await expect(quirkyPage.getByText(/Folder author alpha,/)).toBeVisible()
})
