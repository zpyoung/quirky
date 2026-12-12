// Settings coverage only: the Pull requests channel toggle and SOUL.md apply/discard. This does
// not exercise a Shepherd bot following the SC-20 to SC-35 template policy; that needs the
// isolated-profile dogfood with a real model (QRK-657).
import { writeFile } from 'node:fs/promises'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const BOT_NAME = 'PR Shepherd'

test('bot settings switch the Pull requests channel and settle a SOUL.md edit', async ({
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await expect(quirkyPage.getByTestId('bots-section')).toBeVisible({ timeout: 30_000 })
  const botId = await quirkyPage.evaluate(async (name) => {
    const result = await window.api.runtime.call({
      method: 'bots.create',
      params: { name, instructions: 'idle 10 minutes, at most 3 nudges', channels: ['home'] }
    })
    if (!result.ok) {
      throw new Error(result.error.message)
    }
    const created: unknown = result.result
    const bot = typeof created === 'object' && created !== null ? Reflect.get(created, 'bot') : null
    const id = typeof bot === 'object' && bot !== null ? Reflect.get(bot, 'id') : null
    if (typeof id !== 'string') {
      throw new Error('bots.create returned no bot id')
    }
    return id
  }, BOT_NAME)
  await quirkyPage.getByTestId('bot-row').filter({ hasText: BOT_NAME }).click()
  await quirkyPage.getByRole('button', { name: 'Bot settings' }).click()

  const channels = quirkyPage.getByTestId('bot-settings-channels')
  const pullRequests = channels.getByTestId('bot-channel-pull-requests')
  await expect(pullRequests).toHaveAttribute('aria-checked', 'false')
  await expect(channels.getByText(/wakes on your PRs opening, leaving draft/)).toBeVisible()
  await pullRequests.click()
  await expect(pullRequests).toHaveAttribute('aria-checked', 'true')
  await testInfo.attach('bot-settings-channels', {
    body: await channels.screenshot(),
    contentType: 'image/png'
  })

  const soulPath = await quirkyPage.evaluate(async (id) => {
    const result = await window.api.runtime.call({ method: 'bots.get', params: { botId: id } })
    if (!result.ok) {
      throw new Error(result.error.message)
    }
    const detail: unknown = result.result
    const path =
      typeof detail === 'object' && detail !== null ? Reflect.get(detail, 'soulPath') : null
    if (typeof path !== 'string') {
      throw new Error('bots.get returned no SOUL.md path')
    }
    return path
  }, botId)
  const soul = quirkyPage.getByTestId('bot-settings-soul')
  await expect(soul.getByText(/Edit in .*SOUL\.md; changes wait here for you\./)).toBeVisible()

  await writeFile(soulPath, `# ${BOT_NAME}\n\nidle 15 minutes, at most 2 nudges\n`, 'utf8')
  const change = soul.getByTestId('bot-soul-change')
  await expect(change).toBeVisible({ timeout: 15_000 })
  await expect(change.getByText('SOUL.md changed on disk', { exact: false })).toBeVisible()
  await expect(change.locator('.monaco-diff-editor')).toBeVisible({ timeout: 15_000 })
  const diffBox = await change.locator('.monaco-diff-editor').boundingBox()
  expect(diffBox?.height ?? 0).toBeGreaterThan(100)
  expect(diffBox?.width ?? 0).toBeGreaterThan(100)
  await expect(change.locator('.monaco-diff-editor')).toContainText(
    'idle 15 minutes, at most 2 nudges'
  )
  await expect(change.getByTestId('bot-soul-apply')).toBeVisible()
  await expect(change.getByTestId('bot-soul-discard')).toBeVisible()
  await testInfo.attach('bot-settings-soul-pending', {
    body: await soul.screenshot(),
    contentType: 'image/png'
  })
  await change.getByTestId('bot-soul-discard').click()
  await expect(soul.getByTestId('bot-soul-settled')).toContainText('Discarded.')
  await expect(soul.locator('pre')).toContainText('idle 10 minutes, at most 3 nudges')

  await writeFile(soulPath, `# ${BOT_NAME}\n\nidle 15 minutes, at most 2 nudges\n`, 'utf8')
  await expect(soul.getByTestId('bot-soul-change')).toBeVisible({ timeout: 15_000 })
  await soul.getByTestId('bot-soul-apply').click()
  await expect(soul.getByTestId('bot-soul-settled')).toContainText(
    `Applied. ${BOT_NAME} uses the new instructions from its next run.`
  )
  await expect(soul.locator('pre')).toContainText('idle 15 minutes, at most 2 nudges')
})
