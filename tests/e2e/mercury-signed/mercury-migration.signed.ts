// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron, type Page, type TestInfo } from '@stablyai/playwright-test'
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'
import { waitForSessionReady } from '../helpers/store'
import { MERCURY_QUALIFIED_RELEASE } from '../../../src/main/mercury/mercury-qualified-release'
import { requireMercuryChoice } from './signed-mercury-choice'

// shaped like a key so the profile is ready; no turn is sent, so nothing reaches Anthropic
const FAKE_KEY = 'sk-ant-api03-signed-qualification-000000000000'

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

async function openAvatarSettings(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'avatar', repoId: null })
    state.openSettingsPage()
  })
  const featureTip = page.getByRole('dialog', { name: 'Voice Dictation is here' })
  if (await featureTip.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Maybe Later' }).click()
  }
}

async function rollBack(page: Page): Promise<void> {
  const migration = page.getByTestId('mercury-migration')
  await migration.getByRole('button', { name: 'Move back to Claude…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Move the avatar and bots back to Claude?' })
  await expect(dialog).toContainText('Mercury stores stay on this host')
  await dialog.getByRole('button', { name: 'Move back to Claude' }).click()
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    'You moved back to Claude. Mercury stores stay on this host.',
    { timeout: 60_000 }
  )
  // the owner drained, so the run reports no stop it couldn't confirm
  await expect(migration).not.toContainText("couldn't confirm Mercury stopped")
  await expect(page.locator('#avatar-engine')).toContainText('Claude')
}

/** The avatar on the installed signed release: chosen, given a key and consent, moved back,
 *  reviewed and moved as a migration, then moved back again, each step rendered. */
async function migrateAndRollBack(page: Page, testInfo: TestInfo, scenario: string) {
  await openAvatarSettings(page)
  await requireMercuryChoice(page)
  const migration = page.getByTestId('mercury-migration')
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    'The avatar and bots run on Claude.'
  )

  const engine = page.locator('#avatar-engine')
  await engine.click()
  await page.getByRole('option', { name: 'Mercury (preview)' }).click()
  await page
    .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
    .getByRole('button', { name: 'Switch to Mercury' })
    .click()
  const profile = page.getByTestId('mercury-profile-avatar')
  await profile.getByLabel('Anthropic API key').fill(FAKE_KEY)
  await profile.getByRole('button', { name: 'Save' }).click()
  await profile.getByRole('switch', { name: 'Allow API charges' }).click()
  await expect(profile.getByTestId('mercury-profile-readiness')).toContainText('Ready', {
    timeout: 30_000
  })
  await capture(page, testInfo, `mercury-signed-${scenario}-avatar-ready`)

  await rollBack(page)
  await capture(page, testInfo, `mercury-signed-${scenario}-rolled-back`)

  await migration.getByRole('button', { name: 'Review move…' }).click()
  const review = page.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
  await expect(review.getByTestId('mercury-migration-plan')).toContainText('Ready to move')
  await capture(page, testInfo, `mercury-signed-${scenario}-review`)
  await review.getByRole('button', { name: 'Move 1 to Mercury' }).click()
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    'The avatar and bots run on Mercury.',
    { timeout: 60_000 }
  )
  await expect(engine).toContainText('Mercury')
  await capture(page, testInfo, `mercury-signed-${scenario}-migrated`)

  await migration.getByRole('button', { name: 'Show diagnostics' }).click()
  const report = page.getByTestId('mercury-migration-diagnostics')
  const parsed: unknown = JSON.parse((await report.textContent()) ?? '')
  expect(parsed).toMatchObject({
    runtime: {
      pinnedTag: MERCURY_QUALIFIED_RELEASE?.tag,
      installedVersion: MERCURY_QUALIFIED_RELEASE?.manifest.version,
      available: true
    },
    rollout: { approvalTag: MERCURY_QUALIFIED_RELEASE?.tag, decision: 'migrated' },
    blockers: []
  })
  expect(JSON.stringify(parsed)).not.toContain(FAKE_KEY)
  await page.keyboard.press('Escape')

  await rollBack(page)
  await capture(page, testInfo, `mercury-signed-${scenario}-rolled-back-again`)
}

test.describe('Mercury migration on the signed packaged app', () => {
  test.describe('a clean profile', () => {
    test.beforeEach(async ({ quirkyPage }) => {
      await waitForSessionReady(quirkyPage)
    })

    test('installs the signed release, migrates the avatar and moves it back', async ({
      quirkyPage
    }, testInfo) => {
      test.setTimeout(600_000)
      await migrateAndRollBack(quirkyPage, testInfo, 'clean')
    })
  })

  test.describe('a profile an earlier Quirky release used', () => {
    test.use({
      // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
      prepareUserData: async ({}, provideFixture) => {
        await provideFixture(async ({ env }) => {
          const previous = process.env.QUIRKY_E2E_PREVIOUS_PACKAGED_EXECUTABLE
          if (!previous) {
            throw new Error('the upgrade case needs the earlier packaged Quirky it upgrades from')
          }
          const earlier = await _electron.launch({
            executablePath: previous,
            args: [...getElectronIsolatedKeychainArgs(), '-ApplePersistenceIgnoreState', 'YES'],
            env: { ...env, QUIRKY_E2E_HEADLESS: '1' }
          })
          try {
            const window = await earlier.firstWindow({ timeout: 120_000 })
            await window.waitForLoadState('domcontentloaded')
            // long enough for the earlier release to write its profile and settings
            await window.waitForTimeout(10_000)
          } finally {
            await closeElectronAppForE2E(earlier)
          }
        })
      }
    })

    test.beforeEach(async ({ quirkyPage }) => {
      await waitForSessionReady(quirkyPage)
    })

    test('opens the earlier profile on Claude, then migrates the avatar and moves it back', async ({
      quirkyPage
    }, testInfo) => {
      test.setTimeout(600_000)
      await migrateAndRollBack(quirkyPage, testInfo, 'upgrade')
    })
  })
})
