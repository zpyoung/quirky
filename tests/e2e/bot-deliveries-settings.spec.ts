import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { test } from './helpers/structured-claude-stub'
import { expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const BOT_NAME = 'Delivery Shepherd'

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

async function call(page: Page, method: string, params: object): Promise<unknown> {
  return page.evaluate(
    async ({ method, params }) => {
      const result = await window.api.runtime.call({ method, params })
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      return result.result
    },
    { method, params }
  )
}

test('bot settings show a held wake while bots are paused and let you discard it', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await expect(quirkyPage.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  // with every bot paused, the new bot's first Home turn waits as a durable delivery
  await call(quirkyPage, 'bots.setAllPaused', { paused: true })
  await call(quirkyPage, 'bots.create', {
    name: BOT_NAME,
    instructions: 'Watch release chores.',
    channels: ['home']
  })
  await quirkyPage.getByTestId('bot-row').filter({ hasText: BOT_NAME }).click()
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()

  const deliveries = quirkyPage.getByTestId('bot-settings-deliveries')
  await deliveries.scrollIntoViewIfNeeded()
  await expect(deliveries).toBeVisible({ timeout: 15_000 })
  await expect(deliveries.getByTestId('bot-next-wake')).toHaveText(
    'Paused. Due wakes wait here and nothing new is sent.'
  )
  const held = deliveries.getByTestId('bot-delivery')
  await expect(held).toHaveCount(1, { timeout: 15_000 })
  await expect(held).toHaveAttribute('data-state', 'ready')
  await expect(held).toContainText('Home')
  await expect(held).toContainText('Waiting')
  await capture(quirkyPage, testInfo, 'bot-deliveries-held')

  await held.getByRole('button', { name: 'Discard' }).click()
  await expect(deliveries.getByText('Nothing waiting to be delivered.')).toBeVisible({
    timeout: 15_000
  })
  await capture(quirkyPage, testInfo, 'bot-deliveries-empty')

  // nothing was sent while paused, and resuming sends nothing you discarded
  await call(quirkyPage, 'bots.setAllPaused', { paused: false })
  await expect(deliveries.getByTestId('bot-next-wake')).toHaveText('Nothing is set to wake it.', {
    timeout: 15_000
  })
  await expect(deliveries.getByTestId('bot-delivery')).toHaveCount(0)
})
