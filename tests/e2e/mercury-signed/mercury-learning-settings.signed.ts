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
import { chooseMercuryEngine, pinnedStage, requireMercuryChoice } from './signed-mercury-choice'
import { skipFreshOnboarding } from './signed-migration-steps'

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
// a new install, so the app's own first launch decides it is one
test.use({ ...journeyFixtures(state), dismissOnboarding: false, seedTestRepo: false })

test.describe('Mercury memory and skills settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await skipFreshOnboarding(quirkyPage)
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
    const engine = quirkyPage.locator('#avatar-engine')
    // a new install starts on Mercury only once Mercury is the approved default
    await (pinnedStage() === 'default'
      ? expect(engine).toContainText('Mercury')
      : expect(profile.getByTestId('mercury-learning')).toHaveCount(0))

    await requireMercuryChoice(quirkyPage)
    const chooseMercury = () =>
      chooseMercuryEngine(quirkyPage, engine, 'Run the avatar on Mercury?')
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
