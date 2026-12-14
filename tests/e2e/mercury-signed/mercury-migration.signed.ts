// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { _electron, type Page, type TestInfo } from '@stablyai/playwright-test'
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'
import { waitForSessionReady } from '../helpers/store'
import { MERCURY_QUALIFIED_RELEASE } from '../../../src/main/mercury/mercury-qualified-release'
import { requireMercuryChoice } from './signed-mercury-choice'
import { call, capture, openAvatarSettings, rollBack } from './signed-migration-steps'

// shaped like a key so the profile is ready; no turn is sent, so nothing reaches Anthropic
const FAKE_KEY = 'sk-ant-api03-signed-qualification-000000000000'
const EARLIER_BOT = {
  name: 'Earlier bot',
  instructions: 'Made by the earlier release.',
  channels: ['home']
}

/** The avatar on the installed signed release: chosen, given a key and consent, moved back,
 *  reviewed and moved as a migration, then moved back again, each step rendered. */
async function migrateAndRollBack(
  page: Page,
  testInfo: TestInfo,
  scenario: string,
  keptBots: string[] = []
) {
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
  const plan = review.getByTestId('mercury-migration-plan')
  await expect(plan).toContainText('Ready to move')
  // a bot the earlier release created is in the plan, still on Claude until it has its own key
  for (const name of keptBots) {
    await expect(plan).toContainText(name)
  }
  await capture(page, testInfo, `mercury-signed-${scenario}-review`)
  await review.getByRole('button', { name: 'Move 1 to Mercury' }).click()
  // only the avatar moves; a kept bot stays on Claude, so the move is partial
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    keptBots.length === 0
      ? 'The avatar and bots run on Mercury.'
      : `1 of ${1 + keptBots.length} run on Mercury.`,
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
            const earlierPage = await earlier.firstWindow({ timeout: 120_000 })
            await earlierPage.waitForLoadState('domcontentloaded')
            // real configuration made by the earlier build, which the upgraded app must keep
            await earlierPage.waitForFunction(() => Boolean(window.api?.runtime), null, {
              timeout: 120_000
            })
            await expect
              .poll(
                () =>
                  call(earlierPage, 'bots.create', EARLIER_BOT).then(
                    () => true,
                    () => false
                  ),
                {
                  timeout: 120_000
                }
              )
              .toBe(true)
            const listed = JSON.stringify(await call(earlierPage, 'bots.list', {}))
            expect(listed).toContain(EARLIER_BOT.name)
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
      const listed = JSON.stringify(await call(quirkyPage, 'bots.list', {}))
      expect(listed).toContain(EARLIER_BOT.name)
      await migrateAndRollBack(quirkyPage, testInfo, 'upgrade', [EARLIER_BOT.name])
    })
  })
})
