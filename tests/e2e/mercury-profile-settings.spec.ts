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

  test('previews the switch, then shows the avatar blocked until Mercury and its key are ready', async ({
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
    // the rollout is a preview until the owner approves a release, so Mercury waits until you join
    const preview = quirkyPage.getByRole('switch', { name: 'Try Mercury (preview)' })
    await preview.click()
    await expect(preview).toBeChecked({ timeout: 15_000 })

    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
    const switchPreview = quirkyPage.getByRole('dialog', { name: 'Run the avatar on Mercury?' })
    await expect(switchPreview).toBeVisible()
    await expect(switchPreview).toContainText(
      'No API key, private memory or tool access is imported.'
    )
    await expect(quirkyPage.getByRole('listbox')).toHaveCount(0)
    // let the dialog finish its open animation before the frame is captured
    await expect(switchPreview).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-profile-switch-preview')
    await switchPreview.getByRole('button', { name: 'Switch to Mercury' }).click()

    // no signed release is pinned in CI, so the profile stays blocked and nothing is billed
    const readiness = profile.getByTestId('mercury-profile-readiness')
    await expect(readiness).toContainText('Not running', { timeout: 15_000 })
    await expect(readiness).toContainText("Mercury isn't installed and ready on this host.")
    await expect(profile.getByLabel('Anthropic API key')).toHaveAttribute('type', 'password')
    await expect(profile.getByRole('switch', { name: 'Allow API charges' })).not.toBeChecked()
    await profile.scrollIntoViewIfNeeded()
    await capture(quirkyPage, testInfo, 'mercury-profile-settings')

    // switching back keeps Claude's own settings and needs no preview
    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Claude' }).click()
    await expect(engine).toContainText('Claude', { timeout: 15_000 })
    await expect(readiness).toHaveCount(0)
  })
})
