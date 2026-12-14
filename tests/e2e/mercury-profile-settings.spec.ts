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

test.describe('Mercury profile settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('keeps Mercury unselectable until a signed, approved release can run here', async ({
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
    const engine = quirkyPage.locator('#avatar-engine')
    await expect(engine).toContainText('Claude')
    await expect(profile).toContainText('Join the Mercury preview on this host to move to Mercury.')

    // joining the preview opens the choice only for a pinned, approved release this host can run;
    // the Linux runner can't run the pin and nothing approves it
    const preview = quirkyPage.getByRole('switch', { name: 'Try Mercury (preview)' })
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })
    await expect(profile).toContainText(
      'No signed Mercury release this Quirky can run is available yet.'
    )
    await engine.click()
    const mercury = quirkyPage.getByRole('option', { name: 'Mercury (preview)' })
    await expect(mercury).toHaveAttribute('aria-disabled', 'true')
    await capture(quirkyPage, testInfo, 'mercury-profile-settings')
    await quirkyPage.keyboard.press('Escape')
    await expect(quirkyPage.getByRole('listbox')).toHaveCount(0)

    // Claude keeps running the avatar, with no Mercury profile details or charges shown
    await expect(engine).toContainText('Claude')
    await expect(profile.getByTestId('mercury-profile-readiness')).toHaveCount(0)
    await expect(profile.getByRole('switch', { name: 'Allow API charges' })).toHaveCount(0)
  })
})
