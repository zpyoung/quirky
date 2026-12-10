import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await testInfo.attach(name, { body: Buffer.from(data, 'base64'), contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test('finds app themes from Settings, paints them live and restores Graphite', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const store = window.__store?.getState()
    await store?.updateSettingsOrThrow({ theme: 'dark', appThemeDark: 'graphite' })
    store?.openSettingsPage()
    store?.openSettingsTarget({ pane: 'appearance', repoId: null })
  })
  const background = () =>
    page
      .locator('html')
      .evaluate((root) => getComputedStyle(root).getPropertyValue('--background').trim())
  const darkPicker = page.getByRole('combobox', { name: 'Dark theme', exact: true })
  const settingsSearch = page.getByPlaceholder('Search settings')
  await settingsSearch.fill('GitHub Dark Dimmed')
  await expect(darkPicker).toHaveText('Graphite')
  await expect.poll(background).toBe('#16171b')

  await darkPicker.click()
  const pickerSearch = page.getByPlaceholder('Search themes…')
  await pickerSearch.fill('dimmed')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.getByRole('option', { name: 'GitHub Dark Dimmed' }).click()
  await expect.poll(background).toBe('#22272e')
  expect(await page.evaluate(async () => (await window.api.settings.get()).appThemeDark)).toBe(
    'github-dark-dimmed'
  )
  await capture(page, testInfo, 'github-dark-dimmed')

  await settingsSearch.fill('Match Terminal')
  await page.evaluate(() =>
    window.__store?.getState().updateSettingsOrThrow({
      terminalColorOverrides: { background: '#f1eee7', foreground: '#151515' }
    })
  )
  await darkPicker.click()
  await pickerSearch.fill('match terminal')
  await page.getByRole('option', { name: 'Match Terminal' }).click()
  await expect(page.locator('html')).toHaveClass(/\blight\b/)
  await expect.poll(background).toBe('#f1eee7')
  await capture(page, testInfo, 'match-terminal-dark-slot-light-palette')

  await darkPicker.click()
  await pickerSearch.fill('graphite')
  await page.getByRole('option', { name: 'Graphite' }).click()
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await expect.poll(background).toBe('#16171b')
})
