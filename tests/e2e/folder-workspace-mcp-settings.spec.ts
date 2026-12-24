import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type { ProjectGroup } from '../../src/shared/project-group-types'

test('switches the host server for just the open folder workspace', async ({
  quirkyPage: page,
  registerPostElectronShutdownCleanup
}) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'quirky-folder-mcp-e2e-')))
  registerPostElectronShutdownCleanup(() => rm(directory, { recursive: true, force: true }))
  await waitForSessionReady(page)
  const folderKey = await page.evaluate(async (folderPath) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Workspace store is unavailable')
    }
    const group = await window.api.runtime
      .call({
        method: 'projectGroup.create',
        params: {
          name: 'MCP folders',
          parentPath: folderPath,
          createdFrom: 'folder-scan'
        }
      })
      .then((reply) => (reply as { result: { group: ProjectGroup } }).result.group)
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'MCP folder', folderPath },
      { runtimeEnvironmentId: null }
    )
    if (!folder) {
      throw new Error('Could not create the folder workspace')
    }
    const result = await window.api.runtime.call({
      method: 'mcpServers.add',
      params: {
        config: { name: 'folder-fixture', command: '/usr/bin/true', args: [], env: [] },
        workspaces: { later: false, on: [], off: [] }
      }
    })
    if (!result.ok) {
      throw new Error(`Could not add the fixture server: ${result.error.code}`)
    }
    return `folder:${folder.id}`
  }, directory)
  await page.evaluate((worktreeId) => {
    window.__store?.getState().openModal('edit-meta', {
      worktreeId,
      executionHostId: 'local',
      focus: 'displayName'
    })
  }, folderKey)

  const dialog = page.getByRole('dialog', { name: 'Workspace details' })
  const toggle = dialog.getByRole('switch', {
    name: 'Give folder-fixture to agents in this folder'
  })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  const readHostList = () =>
    page.evaluate(() => window.api.runtime.call({ method: 'mcpServers.list' }))
  await expect.poll(readHostList).toMatchObject({
    ok: true,
    result: {
      servers: [{ name: 'folder-fixture', workspaces: { later: false, on: [folderKey], off: [] } }]
    }
  })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect.poll(readHostList).toMatchObject({
    ok: true,
    result: { servers: [{ name: 'folder-fixture', workspaces: { later: false, on: [], off: [] } }] }
  })
})
