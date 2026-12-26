import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type { GlobalSettings } from '../../src/shared/global-settings-types'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

async function openSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__store!.getState().openSettingsPage()
  })
  await expect(page.getByPlaceholder('Search settings')).toBeVisible({ timeout: 10_000 })
}

async function delegationRouting(page: Page): Promise<GlobalSettings['delegationRouting']> {
  return page.evaluate(async () => (await window.api.settings.get()).delegationRouting)
}

test('peers settings route delegated tasks by role and opt into shadow retention', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await openSettings(quirkyPage)

  await quirkyPage.getByPlaceholder('Search settings').fill('routing')
  const peers = quirkyPage.locator('[data-settings-section="peers"]')
  // The routing terms surface through the pane's own search entry; activate it for real.
  const routingOption = quirkyPage.getByRole('option', { name: /Delegated model routing/ })
  await expect(routingOption).toBeVisible({ timeout: 15_000 })
  await routingOption.click()
  await expect(peers.getByText('Delegated model routing')).toBeVisible({ timeout: 15_000 })
  await expect(peers.getByText('Independent review')).toBeVisible()
  await expect(peers.getByText('Fallback model')).toBeVisible()

  // Routing is opt-in: until it is switched on, delegations keep the plain pin-or-lead pick.
  const routeByRole = peers.getByRole('switch', { name: 'Route by role' })
  await expect(routeByRole).toBeVisible()
  await expect(routeByRole).toHaveAttribute('data-state', 'unchecked')

  const shadow = peers.getByRole('switch', { name: 'Shadow retention suggestions' })
  await expect(shadow).toHaveAttribute('data-state', 'unchecked')

  await routeByRole.click()
  await expect(routeByRole).toHaveAttribute('data-state', 'checked')
  await expect.poll(async () => (await delegationRouting(quirkyPage))?.enabled).toBe(true)

  await shadow.click()
  await expect.poll(async () => (await delegationRouting(quirkyPage))?.shadowRetention).toBe(true)

  await capture(quirkyPage, testInfo, 'delegation-routing-settings')
})
