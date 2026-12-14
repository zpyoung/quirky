// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { _electron, type Page, type TestInfo } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'
import { waitForSessionReady } from '../helpers/store'
import { MERCURY_QUALIFIED_RELEASE } from '../../../src/main/mercury/mercury-qualified-release'
import { MERCURY_API_CONSENT_REVISION } from '../../../src/shared/mercury-profiles'
import { chooseMercuryEngine, pinnedStage, requireMercuryChoice } from './signed-mercury-choice'
import {
  call,
  capture,
  openAvatarSettings,
  rollBack,
  skipFreshOnboarding
} from './signed-migration-steps'

// shaped like a key so the profile is ready; no turn is sent, so nothing reaches Anthropic
const FAKE_KEY = 'sk-ant-api03-signed-qualification-000000000000'
const FAKE_BOT_KEY = 'sk-ant-api03-signed-qualification-bot-0000000000'
const EARLIER_BOT = {
  name: 'Earlier bot',
  instructions: 'Made by the earlier release.',
  channels: ['home']
}

/**
 * The avatar on the installed signed release, as this build's approval stage has it start: a new
 * install at default already on Mercury with no key or consent, every other start on Claude, where
 * an earlier install first keeps Claude. Then it is given a key and consent, moved back, reviewed
 * and moved as a migration, a bot made after the move starts on Mercury without consent, and all
 * moves back again, each step rendered.
 */
async function migrateAndRollBack(
  page: Page,
  testInfo: TestInfo,
  scenario: 'clean' | 'upgrade',
  keptBots: { id: string; name: string }[] = []
) {
  const stage = pinnedStage()
  await openAvatarSettings(page)
  await requireMercuryChoice(page)
  const migration = page.getByTestId('mercury-migration')
  const state = migration.getByTestId('mercury-migration-state')
  const engine = page.locator('#avatar-engine')
  if (scenario === 'clean' && stage === 'default') {
    await expect(state).toContainText(
      'New profiles start on Mercury. Nothing runs or charges until you add a key and allow API charges.'
    )
    await expect(engine).toContainText('Mercury')
    expect(await profileOf(page, { role: 'avatar' })).toMatchObject({
      engine: 'mercury',
      consent: null,
      credential: { present: false }
    })
    await expectNewBotWithoutConsent(page)
  } else {
    await expect(state).toContainText(
      stage === 'default'
        ? 'Mercury is now the recommended engine for the avatar and bots. Nothing moves until you review it.'
        : 'The avatar and bots run on Claude. Nothing moves until you review it.'
    )
    await expect(engine).toContainText('Claude')
  }
  await capture(page, testInfo, `mercury-signed-${scenario}-${stage}-start`, state)
  if (scenario === 'upgrade') {
    // an earlier install may keep Claude; nothing moves and it can still review the move later
    await migration.getByRole('button', { name: 'Keep Claude' }).click()
    await expect(state).toContainText('You chose to keep Claude. You can review the move any time.')
    await expect(engine).toContainText('Claude')
    expect(await diagnostics(page)).toMatchObject({ rollout: { stage, decision: 'declined' } })
    await capture(page, testInfo, `mercury-signed-${scenario}-${stage}-declined`, state)
  }

  await chooseMercuryEngine(page, engine, 'Run the avatar on Mercury?')
  const profile = page.getByTestId('mercury-profile-avatar')
  await profile.getByLabel('Anthropic API key').fill(FAKE_KEY)
  await profile.getByRole('button', { name: 'Save' }).click()
  await profile.getByRole('switch', { name: 'Allow API charges' }).click()
  await expect(profile.getByTestId('mercury-profile-readiness')).toContainText('Ready', {
    timeout: 30_000
  })
  await capture(
    page,
    testInfo,
    `mercury-signed-${scenario}-avatar-ready`,
    profile.getByTestId('mercury-profile-readiness')
  )

  await rollBack(page)
  await capture(page, testInfo, `mercury-signed-${scenario}-rolled-back`, state)

  await migration.getByRole('button', { name: 'Review move…' }).click()
  const review = page.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
  const plan = review.getByTestId('mercury-migration-plan')
  await expect(plan).toContainText('Ready to move')
  // a bot the earlier release created is in the plan, still on Claude until it has its own key
  for (const { name } of keptBots) {
    await expect(plan).toContainText(name)
  }
  await capture(page, testInfo, `mercury-signed-${scenario}-review`, plan)
  await review.getByRole('button', { name: 'Move 1 to Mercury' }).click()
  // only the avatar moves; a kept bot stays on Claude, so the move is partial
  await expect(migration.getByTestId('mercury-migration-state')).toContainText(
    keptBots.length === 0
      ? 'The avatar and bots run on Mercury.'
      : `1 of ${1 + keptBots.length} run on Mercury.`,
    { timeout: 60_000 }
  )
  await expect(engine).toContainText('Mercury')
  await capture(page, testInfo, `mercury-signed-${scenario}-migrated`, state)

  const parsed = await diagnostics(page)
  expect(parsed).toMatchObject({
    runtime: {
      pinnedTag: MERCURY_QUALIFIED_RELEASE?.tag,
      installedVersion: MERCURY_QUALIFIED_RELEASE?.manifest.version,
      available: true
    },
    rollout: {
      stage,
      approvalTag: MERCURY_QUALIFIED_RELEASE?.tag,
      decision: 'migrated',
      defaultEngine: 'mercury'
    },
    blockers: []
  })
  // each kept bot is in the run, refused for want of its own key, and stays on Claude
  expect(latestRun(parsed)).toMatchObject({
    direction: 'to-mercury',
    slots: [
      { role: 'avatar', from: 'claude', to: 'mercury', result: 'moved' },
      ...keptBots.map(({ id }) => ({
        role: 'bot',
        botId: id,
        from: 'claude',
        result: 'blocked',
        block: 'credential-missing'
      }))
    ]
  })
  expect(JSON.stringify(parsed)).not.toContain(FAKE_KEY)
  await expectNewBotWithoutConsent(page)

  await rollBack(page)
  await capture(page, testInfo, `mercury-signed-${scenario}-rolled-back-again`, state)
}

/** The id of the bot named `name` anywhere in a bots listing, or null. */
function botIdNamed(listing: unknown, name: string): string | null {
  if (Array.isArray(listing)) {
    for (const entry of listing) {
      const found = botIdNamed(entry, name)
      if (found !== null) {
        return found
      }
    }
    return null
  }
  if (typeof listing !== 'object' || listing === null) {
    return null
  }
  const id = Reflect.get(listing, 'id')
  if (Reflect.get(listing, 'name') === name && typeof id === 'string') {
    return id
  }
  return botIdNamed(Object.values(listing), name)
}

/** One Mercury profile as the host lists it. */
async function profileOf(
  page: Page,
  target: { role: 'avatar' } | { role: 'bot'; botId: string }
): Promise<Record<string, unknown>> {
  const listed = z
    .object({
      profiles: z.array(
        z.looseObject({ role: z.enum(['avatar', 'bot']), botId: z.string().nullable() })
      )
    })
    .parse(await call(page, 'mercuryProfiles.list', {}))
  const found = listed.profiles.filter((profile) =>
    target.role === 'avatar' ? profile.role === 'avatar' : profile.botId === target.botId
  )
  expect(found, `exactly one Mercury profile for ${target.role}`).toHaveLength(1)
  return found[0] ?? {}
}

/** A bot made now starts on Mercury with no key and no consent to spend, so it can't run; it is
 *  then deleted so the runs that follow cover the same profiles. */
async function expectNewBotWithoutConsent(page: Page): Promise<void> {
  const created = z.object({ bot: z.object({ id: z.string() }) }).parse(
    await call(page, 'bots.create', {
      name: 'Made after the move',
      instructions: 'Wait for work.',
      channels: ['home']
    })
  )
  const botId = created.bot.id
  const profile = await profileOf(page, { role: 'bot', botId })
  expect(profile).toMatchObject({
    engine: 'mercury',
    consent: null,
    credential: { present: false }
  })
  expect(profile.readiness).not.toMatchObject({ state: 'ready' })
  expect(await call(page, 'bots.delete', { botId })).toMatchObject({ ok: true })
}

/** The newest run in a migration report. */
function latestRun(report: unknown): unknown {
  return z.object({ runs: z.array(z.unknown()).min(1) }).parse(report).runs[0]
}

/** The migration report as Settings shows it. */
async function diagnostics(page: Page): Promise<unknown> {
  const migration = page.getByTestId('mercury-migration')
  await migration.getByRole('button', { name: 'Show diagnostics' }).click()
  const parsed: unknown = JSON.parse(
    (await page.getByTestId('mercury-migration-diagnostics').textContent()) ?? ''
  )
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('mercury-migration-diagnostics')).toHaveCount(0)
  return parsed
}

test.describe('Mercury migration on the signed packaged app', () => {
  test.describe('a clean profile', () => {
    // a new install, so the app's own first launch decides it is one
    test.use({ dismissOnboarding: false, seedTestRepo: false })
    test.beforeEach(async ({ quirkyPage }) => {
      await waitForSessionReady(quirkyPage)
      await skipFreshOnboarding(quirkyPage)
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

    test('opens the earlier profile on Claude, migrates the avatar alone, then moves its keyed bot too and back', async ({
      quirkyPage
    }, testInfo) => {
      test.setTimeout(600_000)
      const id = botIdNamed(await call(quirkyPage, 'bots.list', {}), EARLIER_BOT.name)
      expect(id, "the earlier release's bot keeps its identity").not.toBeNull()
      const kept = { id: id ?? '', name: EARLIER_BOT.name }
      await migrateAndRollBack(quirkyPage, testInfo, 'upgrade', [kept])

      // given its own key and consent, the earlier bot moves with the avatar and back again
      const target = { role: 'bot', botId: kept.id }
      await call(quirkyPage, 'mercuryProfiles.setCredential', { target, apiKey: FAKE_BOT_KEY })
      await call(quirkyPage, 'mercuryProfiles.setConsent', {
        target,
        revision: MERCURY_API_CONSENT_REVISION,
        accepted: true
      })
      const migration = quirkyPage.getByTestId('mercury-migration')
      await migration.getByRole('button', { name: 'Review move…' }).click()
      const review = quirkyPage.getByRole('dialog', {
        name: 'Move the avatar and bots to Mercury?'
      })
      await review.getByRole('button', { name: 'Move 2 to Mercury' }).click()
      await expect(migration.getByTestId('mercury-migration-state')).toContainText(
        'The avatar and bots run on Mercury.',
        { timeout: 60_000 }
      )
      await capture(
        quirkyPage,
        testInfo,
        'mercury-signed-upgrade-bot-migrated',
        migration.getByTestId('mercury-migration-state')
      )
      const both = await diagnostics(quirkyPage)
      expect(latestRun(both)).toMatchObject({
        direction: 'to-mercury',
        slots: [
          { role: 'avatar', result: 'moved' },
          { role: 'bot', botId: kept.id, from: 'claude', to: 'mercury', result: 'moved' }
        ]
      })
      expect(JSON.stringify(both)).not.toContain(FAKE_BOT_KEY)
      await rollBack(quirkyPage)
      expect(latestRun(await diagnostics(quirkyPage))).toMatchObject({
        direction: 'to-claude',
        slots: [
          {
            role: 'avatar',
            from: 'mercury',
            to: 'claude',
            result: 'moved',
            stopConfirmed: true
          },
          {
            role: 'bot',
            botId: kept.id,
            from: 'mercury',
            to: 'claude',
            result: 'moved',
            stopConfirmed: true
          }
        ]
      })
      await capture(
        quirkyPage,
        testInfo,
        'mercury-signed-upgrade-bot-rolled-back',
        migration.getByTestId('mercury-migration-state')
      )
      expect(botIdNamed(await call(quirkyPage, 'bots.list', {}), EARLIER_BOT.name)).toBe(kept.id)
    })
  })
})
