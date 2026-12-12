/**
 * End-to-end coverage for the Automations runs surface.
 *
 * The test intentionally does not depend on seeded run history: a fresh E2E
 * profile may have no automations, but the Runs navigation and empty state must
 * still be usable.
 */

import type { ElectronApplication } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { captureRendererScreenshot } from './helpers/native-chat-view'
import { waitForSessionReady } from './helpers/store'

// Holds automation.list in this test's Electron main process until released, then fails it:
// the fixture the rail error capture already uses, so the page renders its real failure branch.
async function holdAutomationList(app: ElectronApplication) {
  const eventName = 'test:release-automation-list'
  await app.evaluate(({ ipcMain }, name) => {
    if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
      throw new Error('Missing Electron invoke registry')
    }
    const original = ipcMain._invokeHandlers.get('runtime:call')
    if (typeof original !== 'function') {
      throw new Error('Missing IPC handler: runtime:call')
    }
    const requested = new Promise((resolve) => {
      ipcMain.once(`${name}:requested`, () => resolve(undefined))
    })
    const released = new Promise((resolve) => {
      ipcMain.once(name, async (_event, acknowledge: () => void) => {
        await requested
        ipcMain.removeHandler('runtime:call')
        ipcMain.handle('runtime:call', original)
        resolve(undefined)
        acknowledge()
      })
    })
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args: { method?: string }) => {
      if (args?.method !== 'automation.list') {
        return original(event, args)
      }
      ipcMain.emit(`${name}:requested`)
      await released
      throw new Error('Fixture load failed')
    })
  }, eventName)
  return async () => {
    await app.evaluate(
      ({ ipcMain }, name) =>
        new Promise((resolve) => {
          ipcMain.emit(name, undefined, resolve)
        }),
      eventName
    )
  }
}

test('opens the runs dashboard and returns to automations', async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)

  await quirkyPage.evaluate(() => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    store.getState().openAutomationsPage()
  })

  const runsButton = quirkyPage.getByRole('button', { name: 'Runs' })
  await expect(runsButton).toBeVisible()
  await runsButton.click()

  await expect(quirkyPage.getByRole('navigation', { name: 'Automations breadcrumb' })).toBeVisible()
  await expect(quirkyPage.getByText('Successful · 24h')).toBeVisible()
  await expect(quirkyPage.getByText('Failed · 24h')).toBeVisible()
  await expect(quirkyPage.getByText('Successful · 7d')).toBeVisible()
  await expect(quirkyPage.getByText('Failed · 7d')).toBeVisible()
  await expect(quirkyPage.getByRole('button', { name: 'Filters' })).toBeVisible()
  await expect(quirkyPage.getByRole('button', { name: 'Refresh runs' })).toBeVisible()
  await expect(quirkyPage.getByText('Automation', { exact: true })).toBeVisible()
  await expect(quirkyPage.getByText('Triggered', { exact: true })).toBeVisible()
  await expect(quirkyPage.getByText('Status', { exact: true })).toBeVisible()

  await quirkyPage
    .getByRole('navigation', { name: 'Automations breadcrumb' })
    .getByRole('button', { name: 'Automations' })
    .click()
  await expect(quirkyPage.getByRole('heading', { name: 'Automations' })).toBeVisible()
  await expect(runsButton).toBeVisible()
})

test('hides the count when automations cannot load, then shows 0 after a successful retry', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await waitForSessionReady(page)
  const releaseList = await holdAutomationList(electronApp)
  let released = false
  const release = async () => {
    if (released) {
      return
    }
    released = true
    await releaseList()
  }
  try {
    await page.evaluate(() => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      store.getState().openAutomationsPage()
    })
    await expect(page.getByLabel('Loading automations', { exact: true })).toBeVisible()
    await release()

    const alert = page.getByRole('alert')
    await expect(alert).toHaveText(/could not (?:be loaded|load automations)/i)
    const retry = page.getByRole('button', { name: 'Retry', exact: true })
    await expect(retry).toBeEnabled()
    // A failed initial load is not an authoritative empty catalog: no count badge.
    await expect(page.locator('[data-rail-page-count]')).toHaveCount(0)
    await captureRendererScreenshot(page, testInfo, 'automation-screenshots', 'automations-error')

    await retry.click()
    await expect(page.locator('[data-rail-page-count]')).toHaveText('0')
    await captureRendererScreenshot(
      page,
      testInfo,
      'automation-screenshots',
      'automations-empty-count'
    )
  } finally {
    await release()
  }
})
