import { mkdirSync } from 'node:fs'
import { expect, test } from './helpers/quirky-app'
import { makeResourceManagerFixtureVisible } from './helpers/resource-manager-visible-fixture'
import { waitForSessionReady } from './helpers/store'
import type { ProjectGroup } from '../../src/shared/project-group-types'

test.use({ seedTestRepo: false })

test('Resource Manager ends a tab-less terminal this run spawned', async ({
  quirkyPage,
  electronApp
}, testInfo) => {
  const folderPath = testInfo.outputPath('notes')
  mkdirSync(folderPath, { recursive: true })
  await waitForSessionReady(quirkyPage)
  await quirkyPage.setViewportSize({ width: 1200, height: 900 })
  const ptyId = await quirkyPage.evaluate(async (folderPath) => {
    const state = window.__store!.getState()
    const group = await window.api.runtime
      .call({
        method: 'projectGroup.create',
        params: {
          name: 'Notes',
          parentPath: folderPath,
          createdFrom: 'folder-scan'
        }
      })
      .then((reply) => (reply as { result: { group: ProjectGroup } }).result.group)
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    if (!group) {
      throw new Error('Could not create project group')
    }
    const folder = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'Notes', folderPath },
      { runtimeEnvironmentId: null }
    )
    if (!folder) {
      throw new Error('Could not create folder workspace')
    }
    const spawned = await window.api.pty.spawn({
      cols: 80,
      rows: 24,
      cwd: folderPath,
      worktreeId: `folder:${folder.id}`,
      initiallyHidden: true
    })
    return spawned.id
  }, folderPath)

  await makeResourceManagerFixtureVisible(electronApp, quirkyPage)
  await quirkyPage.getByRole('button', { name: /^Resource Manager,/ }).click()
  await quirkyPage.getByRole('tab', { name: 'PTYs', exact: true }).click()
  const panel = quirkyPage.getByRole('tabpanel', { name: /^PTYs/ })
  await expect(panel.getByText(/1 without a tab/)).toBeVisible()
  await panel.getByRole('button', { name: /^End / }).click()
  const dialog = quirkyPage.getByRole('dialog', { name: /^End .*\?$/ })
  await dialog.getByRole('button', { name: 'End terminal', exact: true }).click()
  // The dialog closes only after End returns, so the row state below is End's result.
  await expect(dialog).toBeHidden()
  await expect(panel.getByRole('button', { name: /^End / })).toHaveCount(0)
  await expect
    .poll(async () =>
      (await quirkyPage.evaluate(() => window.api.pty.listSessions({ connectionId: null }))).map(
        (session) => session.id
      )
    )
    .not.toContain(ptyId)
})
