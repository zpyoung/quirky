import { expect, test } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForSessionReady } from './helpers/store'

test('reports why Force Reload was canceled and keeps the live renderer', async ({
  electronApp,
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await quirkyPage.locator('.xterm-screen').first().click()
  const beforeReload = await quirkyPage.evaluate(() => performance.timeOrigin)
  // Electron can close the transient dialog before Playwright's dismissal reaches it.
  quirkyPage.once('dialog', (dialog) => void dialog.dismiss().catch(() => undefined))

  await electronApp.evaluate(({ BrowserWindow, ipcMain }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
    const channel = 'app:stage-before-unload-sync'
    const [stageCheckpoint] = ipcMain.listeners(channel)
    if (!window || !stageCheckpoint) {
      throw new Error('Main window or session checkpoint IPC is unavailable')
    }
    ipcMain.removeAllListeners(channel)
    ipcMain.once(channel, (event) => {
      ipcMain.on(channel, (...args) => {
        Reflect.apply(stageCheckpoint, ipcMain, args)
      })
      event.returnValue = { ok: false }
    })
    window.webContents.reloadIgnoringCache()
  })

  await expect(
    quirkyPage.getByText(/Reload canceled:.*Failed to stage renderer state before unload/)
  ).toBeVisible()
  expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(beforeReload)
})
