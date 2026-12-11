import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { addRepoWithWorkspaces } from './helpers/repo-with-workspaces'
import { waitForSessionReady } from './helpers/store'

for (const mode of ['held', 'older owner', 'held after review'] as const) {
  test(`sidebar force review: ${mode} cannot remove the scratch checkout`, async ({
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    await waitForSessionReady(page)
    const {
      ids: [id]
    } = await addRepoWithWorkspaces(page, testInfo, 1)
    const checkout = await page.evaluate((workspaceId) => {
      const state = window.__store!.getState()
      const worktree = state.getKnownWorktreeById(workspaceId)
      if (!worktree) {
        throw new Error('Missing scratch checkout')
      }
      return worktree.path
    }, id)
    await electronApp.evaluate(({ ipcMain }, scenario) => {
      if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
        throw new Error('Cannot intercept the scratch app IPC handlers')
      }
      const call = ipcMain._invokeHandlers.get('runtime:call')
      if (typeof call !== 'function') {
        throw new Error('Runtime handler missing')
      }
      ipcMain.removeHandler('runtime:call')
      ipcMain.handle('runtime:call', async (event, args: { method: string; params?: unknown }) => {
        if (args.method !== 'workspaceCleanup.reviewSidebarRemoval') {
          return call(event, args)
        }
        const result = await call(event, args)
        if (scenario === 'held') {
          return { ...result, ok: true, result: { status: 'held' } }
        }
        if (scenario === 'older owner') {
          return {
            ...result,
            ok: false,
            error: { code: 'method_not_found', message: 'Unknown method' }
          }
        }
        return result
      })
      const writes: unknown[] = []
      Object.defineProperty(ipcMain, 'sidebarRemovalFixtureWrites', { value: writes })
      ipcMain.removeHandler('worktrees:remove')
      ipcMain.handle('worktrees:remove', (_event, args: unknown) => {
        writes.push(args)
        throw new Error('This workspace is on hold and can’t be deleted.')
      })
    }, mode)
    await page.evaluate((workspaceId) => {
      const store = window.__store!
      const state = store.getState()
      const worktree = state.getKnownWorktreeById(workspaceId)
      if (!worktree) {
        throw new Error('Missing scratch checkout')
      }
      store.setState({
        deleteStateByWorktreeId: {
          [workspaceId]: {
            isDeleting: false,
            error: null,
            canForceDelete: true,
            forceDeleteReason: 'dirty',
            executionHostId: worktree.hostId
          }
        }
      })
      state.openModal('delete-worktree', {
        worktreeId: workspaceId,
        worktreeDeleteIdentities: [
          { id: workspaceId, instanceId: worktree.instanceId, hostId: worktree.hostId }
        ]
      })
    }, id)

    const capture = async (name: string) => {
      await page.evaluate(() => {
        const { promise, resolve } = Promise.withResolvers<void>()
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        return promise
      })
      const cdp = await page.context().newCDPSession(page)
      try {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        await writeFile(testInfo.outputPath(name), Buffer.from(data, 'base64'))
      } finally {
        await cdp.detach()
      }
    }
    const dialog = page.getByRole('dialog', { name: /Delete workspace-0/ })
    const force = dialog.getByRole('button', { name: 'Force Delete', exact: true })
    await expect(dialog).toBeVisible()
    if (mode === 'held after review') {
      await expect(force).toBeEnabled()
      await capture('sidebar-removal-reviewed.png')
      await force.click()
      await expect(page.getByText('This workspace is on hold and can’t be deleted.')).toBeVisible()
      await capture('sidebar-removal-late-hold.png')
    } else {
      await expect(dialog.getByRole('status')).toContainText(
        mode === 'held'
          ? 'This workspace is on hold'
          : 'Couldn’t verify workspace deletion with its owning host'
      )
      await expect(force).toBeDisabled()
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled()
      await capture(
        mode === 'held' ? 'sidebar-removal-held.png' : 'sidebar-removal-older-owner.png'
      )
    }
    const writes = await electronApp.evaluate(({ ipcMain }) =>
      'sidebarRemovalFixtureWrites' in ipcMain ? ipcMain.sidebarRemovalFixtureWrites : null
    )
    expect(writes).toEqual(
      mode === 'held after review'
        ? [
            expect.objectContaining({
              worktreeId: id,
              force: true,
              allowUnverifiedPtyStop: true,
              sidebarRemovalReceipt: expect.stringMatching(/^[a-f0-9]{64}$/)
            })
          ]
        : []
    )
    expect(await readFile(join(checkout, 'README.md'), 'utf8')).toBe('workspaces\n')
  })
}
