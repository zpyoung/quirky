import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const BOT_NAME = 'Channel Shepherd'

test('bot channel setup offers file import without token fields', async ({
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
  const composer = quirkyPage
    .locator('[data-composer-toolbar]')
    .filter({ hasText: 'Bot tools only' })
  await expect(composer).toBeVisible()
  await expect(composer.getByRole('button', { name: /^Permission mode:/ })).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: `Show ${BOT_NAME} chats` }).click()
  const tree = quirkyPage.getByTestId('bot-chat-tree')
  await expect(tree.getByRole('button', { name: 'Home', exact: true })).toBeVisible()
  await quirkyPage.getByRole('button', { name: `Hide ${BOT_NAME} chats` }).click()
  await expect(tree).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: 'Bot options' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Review legacy channel data' }).click()
  const legacy = quirkyPage.getByRole('dialog', { name: 'Review legacy channel data' })
  await expect(legacy.getByText('No unattributed records to review.')).toBeVisible()
  await legacy
    .locator('[data-slot="dialog-footer"]')
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await expect(legacy).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()
  const reviews = quirkyPage.getByTestId('bot-review-settings')
  await expect(reviews.getByRole('combobox', { name: 'Hosted reviews' })).toHaveText('Off')
  await expect(reviews.getByText(/Review chats cannot run tools/)).toBeVisible()
  const settings = quirkyPage.getByTestId('bot-slack-settings')
  await expect(settings.getByRole('button', { name: 'Import Slack credentials' })).toBeVisible()
  await expect(settings.getByText(/can read history in any public channel/)).toBeVisible()
  await expect(settings.getByRole('textbox')).toHaveCount(0)
  await testInfo.attach('bot-channel-settings', {
    body: await settings.screenshot(),
    contentType: 'image/png'
  })
  const gmail = quirkyPage.getByTestId('bot-gmail-settings')
  await expect(gmail.getByRole('button', { name: 'Connect Gmail' })).toBeVisible()
  await expect(gmail.getByRole('textbox')).toHaveCount(0)
  await testInfo.attach('bot-gmail-settings', {
    body: await gmail.screenshot(),
    contentType: 'image/png'
  })
  const botSettings = quirkyPage.getByTestId('bot-settings')
  await botSettings.getByRole('button', { name: 'Delete bot', exact: true }).click()
  await expect(botSettings.getByText(/Outsider channel chats are removed/)).toBeVisible()
  await testInfo.attach('bot-delete-confirmation', {
    body: await botSettings.screenshot(),
    contentType: 'image/png'
  })
})
