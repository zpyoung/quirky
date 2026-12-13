import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('mercury-learning-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test.describe('Mercury memory and skills settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('labels every memory and skill feature unavailable, with its reason, while Mercury cannot run', async ({
    quirkyPage
  }, testInfo) => {
    await quirkyPage.evaluate(() => {
      const state = window.__store!.getState()
      state.openSettingsTarget({ pane: 'avatar', repoId: null })
      state.openSettingsPage()
    })
    const featureTip = quirkyPage.getByRole('dialog', { name: 'Voice Dictation is here' })
    if (await featureTip.isVisible().catch(() => false)) {
      await quirkyPage.getByRole('button', { name: 'Maybe Later' }).click()
    }
    const profile = quirkyPage.getByTestId('mercury-profile-avatar')
    await profile.scrollIntoViewIfNeeded()
    await expect(profile).toBeVisible({ timeout: 15_000 })
    await expect(profile.getByTestId('mercury-learning')).toHaveCount(0)

    const engine = quirkyPage.locator('#avatar-engine')
    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
    const preview = quirkyPage.getByRole('dialog', { name: 'Run the avatar on Mercury?' })
    await preview.getByRole('button', { name: 'Switch to Mercury' }).click()

    // no Mercury release is installed in CI, so Quirky can't ask an owner and claims nothing
    const learning = profile.getByTestId('mercury-learning')
    await expect(learning).toBeVisible({ timeout: 15_000 })
    const features = learning.getByTestId('mercury-learning-features')
    await expect(features.locator('li')).toHaveCount(10, { timeout: 30_000 })
    await expect(features.locator('li[data-available="true"]')).toHaveCount(0)
    for (const row of await features.locator('li').all()) {
      await expect(row).toContainText(
        "Mercury isn't running for this profile, so Quirky couldn't ask it."
      )
    }
    for (const name of [
      'Chats save notes',
      'Chats propose skills from finished work',
      'Chats use approved skills'
    ]) {
      const toggle = learning.getByRole('switch', { name })
      await expect(toggle).not.toBeChecked()
      await expect(toggle).toBeDisabled()
    }
    await expect(learning.getByTestId('mercury-notes')).toHaveCount(0)
    await expect(learning.getByTestId('mercury-skill-reviews')).toHaveCount(0)
    await learning.scrollIntoViewIfNeeded()
    await capture(quirkyPage, testInfo, 'mercury-learning-unavailable')

    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Claude' }).click()
    await expect(engine).toContainText('Claude', { timeout: 15_000 })
    await expect(profile.getByTestId('mercury-learning')).toHaveCount(0)
  })
})
