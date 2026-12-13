import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test.describe('Mercury runtime settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('shows the opt-in runtime as unavailable until a signed release is pinned', async ({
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
    const row = quirkyPage.getByTestId('mercury-runtime-setting')
    await row.scrollIntoViewIfNeeded()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await expect(row.getByText('Mercury runtime (preview)')).toBeVisible()
    await expect(row.getByRole('status')).toContainText(
      'No signed Mercury release is qualified for this Quirky build yet.',
      { timeout: 15_000 }
    )
    // nothing can be installed, repaired or removed while no signed release is pinned
    await expect(row.getByRole('button')).toHaveCount(0)
    // the avatar keeps its existing engine
    await expect(quirkyPage.locator('#avatar-engine')).toContainText('Claude')

    const cdp = await quirkyPage.context().newCDPSession(quirkyPage)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const screenshot = testInfo.outputPath(
        'appearance-screenshots',
        'mercury-runtime-settings.png'
      )
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach('mercury-runtime-settings', {
        path: screenshot,
        contentType: 'image/png'
      })
    } finally {
      await cdp.detach()
    }
  })
})
