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

test.describe('Mercury spending settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('sets a shared limit, asks before raising it, and lets no profile spend without Mercury', async ({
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
    // the Linux runner can't run the pinned release and no approval names it, so the avatar stays
    // on Claude with no spend of its own
    const engine = quirkyPage.locator('#avatar-engine')
    await engine.click()
    await expect(quirkyPage.getByRole('option', { name: 'Mercury (preview)' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await quirkyPage.keyboard.press('Escape')
    await expect(engine).toContainText('Claude')
    await expect(profile.locator('[data-testid^="mercury-spend-"]')).toHaveCount(0)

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
