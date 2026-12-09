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
  const reason = 'Test checkpoint disk write failed'

  await electronApp.evaluate(({ BrowserWindow, ipcMain }, reason) => {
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
      event.returnValue = { ok: false, error: reason }
    })
    window.webContents.reloadIgnoringCache()
  }, reason)

  await expect(
    quirkyPage.getByText(`Reload canceled: the session snapshot could not be saved (${reason}).`, {
      exact: true
    })
  ).toBeVisible()
  expect(await quirkyPage.evaluate(() => performance.timeOrigin)).toBe(beforeReload)
})
