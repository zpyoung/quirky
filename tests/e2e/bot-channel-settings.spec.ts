import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const BOT_NAME = 'Channel Shepherd'

test('Slack settings offer credential file import without a token field', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await expect(quirkyPage.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  await quirkyPage.evaluate(async (name) => {
    const result = await window.api.runtime.call({
      method: 'bots.create',
      params: { name, instructions: 'Watch release chores.', channels: ['home'] }
    })
    if (!result.ok) {
      throw new Error(result.error.message)
    }
  }, BOT_NAME)
  await quirkyPage.getByTestId('bot-row').filter({ hasText: BOT_NAME }).click()
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()
  const settings = quirkyPage.getByTestId('bot-slack-settings')
  await expect(settings.getByRole('button', { name: 'Import Slack credentials' })).toBeVisible()
  await expect(settings.getByRole('textbox')).toHaveCount(0)
  await testInfo.attach('bot-channel-settings', {
    body: await settings.screenshot(),
    contentType: 'image/png'
  })
})
