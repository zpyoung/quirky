import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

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

test.describe('Mercury memory and skills settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('says once why memory and skills are unavailable while Mercury cannot be chosen, and offers no switch', async ({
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

    // the Linux runner can't run the pinned release and no approval names it, so the host refuses
    // Mercury and the profile says why once
    await expect(profile).toContainText('Join the Mercury preview on this host to move to Mercury.')
    const engine = quirkyPage.locator('#avatar-engine')
    await engine.click()
    await expect(quirkyPage.getByRole('option', { name: 'Mercury (preview)' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await quirkyPage.keyboard.press('Escape')
    await expect(quirkyPage.getByRole('listbox')).toHaveCount(0)
    await expect(engine).toContainText('Claude')
    await expect(profile.getByTestId('mercury-learning')).toHaveCount(0)
    await expect(profile.getByTestId('mercury-notes')).toHaveCount(0)
    await expect(profile.getByTestId('mercury-skill-reviews')).toHaveCount(0)
    await capture(quirkyPage, testInfo, 'mercury-learning-unavailable')
  })
})
