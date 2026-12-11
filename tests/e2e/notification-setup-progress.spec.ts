import { mkdir, writeFile } from 'node:fs/promises'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('marks enabled notifications done with retired preferences off', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const state = window.__store?.getState()
    if (!state?.settings) {
      throw new Error('Settings are not ready')
    }
    await state.updateSettingsOrThrow({
      notifications: {
        ...state.settings.notifications,
        enabled: true,
        agentTaskComplete: false,
        terminalBell: false
      }
    })
    state.openModal('setup-guide')
  })
  await expect(
    page.evaluate(async () => (await window.api.settings.get()).notifications)
  ).resolves.toMatchObject({
    enabled: true,
    agentTaskComplete: false,
    terminalBell: false
  })

  const checklist = page.getByRole('dialog', { name: 'Getting started' })
  await checklist.getByRole('button', { name: 'Turn on notifications', exact: true }).click()
  await expect(checklist.getByRole('heading', { name: 'Turn on notifications' })).toBeVisible()
  await expect(checklist.getByText('Done', { exact: true })).toBeVisible()

  const hostWindow = await electronApp.browserWindow(page)
  expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
    false,
    false
  ])
  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(
      testInfo.outputPath('appearance-screenshots', 'setup-guide-notifications-done.png'),
      Buffer.from(data, 'base64')
    )
  } finally {
    await cdp.detach()
  }
})
