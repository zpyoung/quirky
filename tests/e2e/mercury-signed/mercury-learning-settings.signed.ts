// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from '../helpers/quirky-app'
import { waitForSessionReady } from '../helpers/store'
import {
  connectProfile,
  journeyFixtures,
  newJourneyState,
  requireJourneyBuild
} from './journey-app'
import { requireMercuryChoice } from './signed-mercury-choice'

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

const state = newJourneyState()
test.use(journeyFixtures(state))

test.describe('Mercury memory and skills settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('asks the signed owner once the profile has a key and consent, offering notes and keeping unmetered work off', async ({
    quirkyPage
  }, testInfo) => {
    requireJourneyBuild()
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

    await requireMercuryChoice(quirkyPage)
    const engine = quirkyPage.locator('#avatar-engine')
    const chooseMercury = async () => {
      await engine.click()
      await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
      await quirkyPage
        .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
        .getByRole('button', { name: 'Switch to Mercury' })
        .click()
      await expect(engine).toContainText('Mercury', { timeout: 15_000 })
    }
    await chooseMercury()
    await connectProfile(profile)
    // the panel asks once when it appears; choose Mercury again so it asks the now-startable owner
    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Claude' }).click()
    await expect(profile.getByTestId('mercury-learning')).toHaveCount(0, { timeout: 15_000 })
    await chooseMercury()

    const learning = profile.getByTestId('mercury-learning')
    const features = learning.getByTestId('mercury-learning-features')
    await expect(features).toBeVisible({ timeout: 120_000 })
    await expect(learning.getByTestId('mercury-learning-down')).toHaveCount(0)
    await expect(features.locator('[data-feature="notes"]')).toHaveAttribute(
      'data-available',
      'true'
    )
    // left out of the managed build, or run without a turn you sent, so nothing meters them
    for (const feature of ['embedding', 'background-processing', 'skill-drafts']) {
      await expect(features.locator(`[data-feature="${feature}"]`)).toHaveAttribute(
        'data-available',
        'false'
      )
    }
    await learning.scrollIntoViewIfNeeded()
    await capture(quirkyPage, testInfo, 'mercury-learning-signed-owner')

    await engine.click()
    await quirkyPage.getByRole('option', { name: 'Claude' }).click()
    await expect(engine).toContainText('Claude', { timeout: 15_000 })
    await expect(profile.getByTestId('mercury-learning')).toHaveCount(0)
  })
})
