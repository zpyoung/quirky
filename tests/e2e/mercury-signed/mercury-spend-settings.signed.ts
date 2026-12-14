// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from '../helpers/quirky-app'
import { waitForSessionReady } from '../helpers/store'
import { requireMercuryChoice } from './signed-mercury-choice'
import { giveAvatarKeyAndConsent } from './signed-migration-steps'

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

test.describe('Mercury spending settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('sets a shared limit, asks before raising it, and keeps unattended work off', async ({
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
    await requireMercuryChoice(quirkyPage)
    await quirkyPage.locator('#avatar-engine').click()
    await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
    await quirkyPage
      .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
      .getByRole('button', { name: 'Switch to Mercury' })
      .click()
    await giveAvatarKeyAndConsent(quirkyPage)

    // with a key and consent the profile is ready, yet this release negotiates no hard budget, so
    // nothing may spend on the key without a turn you sent and unattended work stays off
    const own = profile.locator('[data-testid^="mercury-spend-"]').first()
    await expect(own.getByTestId('mercury-spend-mode')).toContainText('may spend on your key yet', {
      timeout: 15_000
    })
    await expect(own.getByRole('switch', { name: 'Allow work you didn’t send' })).toBeDisabled()

    const shared = quirkyPage.getByTestId('mercury-spend-shared')
    await shared.scrollIntoViewIfNeeded()
    const day = shared.getByTestId('mercury-spend-period-day')
    await day.getByRole('textbox', { name: 'Today' }).fill('5')
    await day.getByRole('button', { name: 'Set limit' }).click()
    await expect(day).toContainText('$0.00 of $5.00', { timeout: 15_000 })

    await day.getByRole('textbox', { name: 'Today' }).fill('10')
    await day.getByRole('button', { name: 'Set limit' }).click()
    const raise = quirkyPage.getByRole('dialog', { name: 'Raise this limit?' })
    await expect(raise).toContainText('Today: $5.00 becomes $10.00')
    await expect(raise).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-spend-raise')
    await raise.getByRole('button', { name: 'Change limit' }).click()
    await expect(day).toContainText('$0.00 of $10.00', { timeout: 15_000 })
    await expect(shared).toContainText('Your Anthropic bill and credit balance are separate')
    await capture(quirkyPage, testInfo, 'mercury-spend-settings')
  })
})
