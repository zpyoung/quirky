// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from '../helpers/quirky-app'
import { waitForSessionReady } from '../helpers/store'
import {
  createJourneyRepo,
  expectOnlyAvatarBriefing,
  expectOnlyFixtureCalls,
  journeyFixtures,
  newJourneyState,
  connectProfile,
  onboardRepo,
  requireJourneyBuild,
  sayToAvatar,
  turnAvatarOn
} from './journey-app'
import { chooseMercuryEngine, requireMercuryChoice } from './signed-mercury-choice'
import { call, openAvatarSettings } from './signed-migration-steps'

/** What the avatar's own profile has settled across its periods, in micro-dollars. */
async function avatarSettledMicros(page: Page, profileKey: string): Promise<number> {
  const summary = await call(page, 'mercurySpend.summary', {})
  const profiles =
    typeof summary === 'object' && summary !== null ? Reflect.get(summary, 'profiles') : []
  const own = Array.isArray(profiles)
    ? profiles.find(
        (entry: unknown) =>
          typeof entry === 'object' &&
          entry !== null &&
          Reflect.get(entry, 'profileKey') === profileKey
      )
    : undefined
  const periods = typeof own === 'object' && own !== null ? Reflect.get(own, 'periods') : []
  return Array.isArray(periods)
    ? Math.max(
        0,
        ...periods.map((period: unknown) =>
          typeof period === 'object' && period !== null
            ? Number(Reflect.get(period, 'settledMicros')) || 0
            : 0
        )
      )
    : 0
}

/** The avatar's Mercury profile key, as the profiles list names it. */
async function avatarProfileKey(page: Page): Promise<string> {
  const listed = await call(page, 'mercuryProfiles.list', {})
  const profiles =
    typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'profiles') : []
  const avatar = Array.isArray(profiles)
    ? profiles.find(
        (entry: unknown) =>
          typeof entry === 'object' && entry !== null && Reflect.get(entry, 'role') === 'avatar'
      )
    : undefined
  const key =
    typeof avatar === 'object' && avatar !== null ? Reflect.get(avatar, 'profileKey') : null
  if (typeof key !== 'string') {
    throw new Error('the avatar has no Mercury profile')
  }
  return key
}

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

test.describe('Mercury spending settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('refuses spend before consent, proves the owner meters hard before any call, and settles only turns you send', async ({
    quirkyPage
  }, testInfo) => {
    test.setTimeout(20 * 60_000)
    const { provider } = state
    requireJourneyBuild()
    await onboardRepo(quirkyPage, createJourneyRepo(state).path)
    // on Mercury with no key or consent yet: no owner may connect, so none has named its calls
    await openAvatarSettings(quirkyPage)
    await requireMercuryChoice(quirkyPage)
    await chooseMercuryEngine(
      quirkyPage,
      quirkyPage.locator('#avatar-engine'),
      'Run the avatar on Mercury?'
    )
    const profile = quirkyPage.getByTestId('mercury-profile-avatar')
    const own = profile.locator('[data-testid^="mercury-spend-"]').first()
    const mode = own.getByTestId('mercury-spend-mode')
    const unattended = own.getByRole('switch', { name: 'Allow work you didn’t send' })
    await expect(mode).toContainText('may spend on your key yet', { timeout: 15_000 })
    await expect(unattended).toBeDisabled()

    // with the key and consent, the memory and skills panel opens the owner's own verified
    // connection, which proves it meters its calls before any of them reaches a provider
    await connectProfile(profile)
    const profileKey = await avatarProfileKey(quirkyPage)
    await expect(mode).toContainText('Mercury names the work behind every call', {
      timeout: 90_000
    })
    expect(provider.requests).toHaveLength(0)
    expect(await avatarSettledMicros(quirkyPage, profileKey)).toBe(0)
    // proven hard, but no limit is in force yet, so unattended work stays off and can't be chosen
    await expect(unattended).toBeDisabled()
    await expect(unattended).not.toBeChecked()

    const shared = quirkyPage.getByTestId('mercury-spend-shared')
    await shared.scrollIntoViewIfNeeded()
    const day = shared.getByTestId('mercury-spend-period-day')
    await day.getByRole('textbox', { name: 'Today' }).fill('5')
    await day.getByRole('button', { name: 'Set limit' }).click()
    await expect(day).toContainText('$0.00 of $5.00', { timeout: 15_000 })
    // a limit is in force now, so it may be chosen, but nothing turns it on for you
    await expect(unattended).toBeEnabled({ timeout: 30_000 })
    await expect(unattended).not.toBeChecked()

    await day.getByRole('textbox', { name: 'Today' }).fill('10')
    await day.getByRole('button', { name: 'Set limit' }).click()
    const raise = quirkyPage.getByRole('dialog', { name: 'Raise this limit?' })
    await expect(raise).toContainText('Today: $5.00 becomes $10.00')
    await expect(raise).toHaveCSS('opacity', '1')
    await capture(quirkyPage, testInfo, 'mercury-spend-raise')
    await raise.getByRole('button', { name: 'Change limit' }).click()
    await expect(day).toContainText('$0.00 of $10.00', { timeout: 15_000 })
    await expect(shared).toContainText('Your Anthropic bill and credit balance are separate')

    expect(provider.requests).toHaveLength(0)
    expect(await avatarSettledMicros(quirkyPage, profileKey)).toBe(0)

    // your switch turns the avatar on: its briefing is your first turn, through the relay to the
    // loopback provider, and the first call anything spends on
    await turnAvatarOn(quirkyPage)
    await expectOnlyAvatarBriefing(provider)
    await expect
      .poll(() => avatarSettledMicros(quirkyPage, profileKey), { timeout: 60_000 })
      .toBeGreaterThan(0)
    const afterBriefing = await avatarSettledMicros(quirkyPage, profileKey)

    // one more turn you sent, metered to the avatar's own profile on top of the briefing
    await sayToAvatar(quirkyPage, provider, 'spend-hard', 'Say hello.', 0)
    await expect
      .poll(() => avatarSettledMicros(quirkyPage, profileKey), { timeout: 60_000 })
      .toBeGreaterThan(afterBriefing)
    await openAvatarSettings(quirkyPage)
    await own.scrollIntoViewIfNeeded()
    await expect(mode).toContainText('Mercury names the work behind every call', {
      timeout: 60_000
    })
    await expect(unattended).toBeEnabled()
    await capture(quirkyPage, testInfo, 'mercury-spend-settings')
    expectOnlyFixtureCalls(provider)
  })
})
