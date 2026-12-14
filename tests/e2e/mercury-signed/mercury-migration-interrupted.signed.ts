// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { _electron, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { expectMigrationActionsOnTheirOwnRow } from '../helpers/mercury-migration-layout'
import { getElectronIsolatedKeychainArgs } from '../helpers/electron-launch-args'
import { waitForSessionReady } from '../helpers/store'
import { MERCURY_API_CONSENT_REVISION } from '../../../src/shared/mercury-profiles'
import { armMainProcessStop } from './main-process-stop-point'
import { pinnedStage, requireMercuryChoice } from './signed-mercury-choice'
import {
  call,
  capture,
  closeLaunchFeatureTips,
  openAvatarSettings,
  rollBack,
  skipFreshOnboarding
} from './signed-migration-steps'

// shaped like keys so both profiles are ready; no turn is sent, so nothing reaches Anthropic
const KEYS = {
  avatar: 'sk-ant-api03-signed-interrupted-avatar-0000',
  bot: 'sk-ant-api03-signed-interrupted-bot-00000000'
}

const Diagnostics = z.looseObject({
  rollout: z.looseObject({ decision: z.string() }),
  runs: z.array(
    z.looseObject({
      phase: z.string(),
      direction: z.string(),
      slots: z.array(z.looseObject({ role: z.string(), result: z.string() }))
    })
  )
})

const profile: { userDataDir: string; env: NodeJS.ProcessEnv } = { userDataDir: '', env: {} }

test.use({
  // a new install, so the app's own first launch decides it is one
  dismissOnboarding: false,
  seedTestRepo: false,
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  prepareUserData: async ({}, provideFixture) => {
    await provideFixture(async (prepared) => {
      profile.userDataDir = prepared.userDataDir
      profile.env = prepared.env
    })
  }
})

/** Launches the packaged app again on the profile the killed one left, as reopening it would. */
async function relaunch(): Promise<{ app: ElectronApplication; page: Page }> {
  const executablePath = process.env.QUIRKY_E2E_PACKAGED_EXECUTABLE
  if (!executablePath) {
    throw new Error('the interrupted case runs only on the packaged app')
  }
  const app = await _electron.launch({
    executablePath,
    args: [...getElectronIsolatedKeychainArgs(), '-ApplePersistenceIgnoreState', 'YES'],
    env: { ...profile.env, QUIRKY_E2E_HEADLESS: '1' }
  })
  const page = await app.firstWindow({ timeout: 120_000 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(
    () => window.__store?.getState().workspaceSessionReady === true,
    null,
    { timeout: 120_000 }
  )
  return { app, page }
}

async function diagnostics(page: Page): Promise<z.infer<typeof Diagnostics>> {
  const migration = page.getByTestId('mercury-migration')
  await migration.getByRole('button', { name: 'Show diagnostics' }).click()
  const report = page.getByTestId('mercury-migration-diagnostics')
  const text = (await report.textContent()) ?? ''
  await page.keyboard.press('Escape')
  await expect(report).toHaveCount(0)
  return Diagnostics.parse(JSON.parse(text))
}

test.describe('an interrupted Mercury migration on the signed packaged app', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await skipFreshOnboarding(quirkyPage)
  })

  test('is found interrupted after a kill mid-run, continues each profile once, and moves back', async ({
    electronApp,
    quirkyPage
  }, testInfo) => {
    test.setTimeout(900_000)
    await openAvatarSettings(quirkyPage)
    await requireMercuryChoice(quirkyPage)
    await call(quirkyPage, 'bots.create', {
      name: 'Helper',
      instructions: 'Wait for work.',
      channels: ['home']
    })
    // bots.list answers summaries, each carrying its bot
    const listed = z
      .object({ bots: z.array(z.object({ bot: z.object({ id: z.string() }) })) })
      .parse(await call(quirkyPage, 'bots.list', {}))
    expect(listed.bots).toHaveLength(1)
    const botId = listed.bots[0].bot.id
    if (pinnedStage() === 'default') {
      // a new install starts both on Mercury with no consent; moving them back gives the run work
      const profiles = z
        .object({
          profiles: z.array(z.object({ engine: z.string(), consent: z.null() }).loose())
        })
        .parse(await call(quirkyPage, 'mercuryProfiles.list', {}))
      expect(profiles.profiles.map((profile) => profile.engine)).toEqual(['mercury', 'mercury'])
      await rollBack(quirkyPage)
    }
    for (const [target, apiKey] of [
      [{ role: 'avatar' }, KEYS.avatar],
      [{ role: 'bot', botId }, KEYS.bot]
    ] as const) {
      await call(quirkyPage, 'mercuryProfiles.setCredential', { target, apiKey })
      await call(quirkyPage, 'mercuryProfiles.setConsent', {
        target,
        revision: MERCURY_API_CONSENT_REVISION,
        accepted: true
      })
    }

    const migration = quirkyPage.getByTestId('mercury-migration')
    await migration.getByRole('button', { name: 'Review move…' }).click()
    const review = quirkyPage.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
    await expect(review.getByRole('button', { name: 'Move 2 to Mercury' })).toBeEnabled()
    await capture(
      quirkyPage,
      testInfo,
      'mercury-signed-interrupted-review',
      review.getByTestId('mercury-migration-plan')
    )

    // the second profile's turn in the run starts only after the first moved and was journaled
    const { stopped } = await armMainProcessStop(
      electronApp,
      { token: 'async migrateSlot(', hit: 2 },
      180_000
    )
    const exited = new Promise<void>((resolve) =>
      electronApp.process().once('exit', () => resolve())
    )
    // the paused main process can't acknowledge the click, so it settles only when the app is killed
    const clicked = review
      .getByRole('button', { name: 'Move 2 to Mercury' })
      .click()
      .then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error))
      )
    const at = await stopped
    expect(at).toMatchObject({
      functionName: expect.stringMatching(/migrateSlot$/),
      hit: 2,
      argument: { role: 'bot', botId }
    })
    await exited
    const clickEnd = await clicked
    if (clickEnd !== null) {
      expect(clickEnd).toContain('has been closed')
    }

    const { app, page } = await relaunch()
    try {
      await closeLaunchFeatureTips(page)
      await openAvatarSettings(page)
      const reopened = page.getByTestId('mercury-migration')
      const interrupted = reopened.getByRole('status')
      await expect(interrupted).toContainText('Interrupted', { timeout: 30_000 })
      await expect(interrupted).toContainText(
        'The last migration stopped partway. Continue it or move back to Claude.'
      )
      await expect(reopened.getByTestId('mercury-migration-state')).toContainText(
        '1 of 2 run on Mercury.'
      )
      // both ways out of the cut-short run; Keep Claude only while you never decided, so a new
      // install you already moved back no longer offers it
      const decided = pinnedStage() === 'default'
      const actions = reopened.getByTestId('mercury-migration-actions')
      for (const name of ['Move back to Claude…', 'Continue migration…']) {
        await expect(actions.getByRole('button', { name, exact: true })).toBeEnabled()
      }
      await expect(actions.getByRole('button', { name: 'Keep Claude', exact: true })).toHaveCount(
        decided ? 0 : 1
      )
      await expect(actions.getByRole('button')).toHaveCount(decided ? 2 : 3)
      await expectMigrationActionsOnTheirOwnRow(reopened)
      await capture(page, testInfo, 'mercury-signed-interrupted-found', reopened)
      const found = await diagnostics(page)
      expect(found.rollout.decision).toBe(decided ? 'rolled-back' : 'undecided')
      expect(found.runs[0]).toMatchObject({
        phase: 'interrupted',
        direction: 'to-mercury',
        slots: [
          { role: 'avatar', result: 'moved' },
          { role: 'bot', result: 'pending' }
        ]
      })
      // restarting moved nothing further
      await expect(page.locator('#avatar-engine')).toContainText('Mercury')

      await reopened.getByRole('button', { name: 'Continue migration…' }).click()
      const resume = page.getByRole('dialog', { name: 'Move the avatar and bots to Mercury?' })
      await expect(resume.getByTestId('mercury-migration-plan')).toContainText('Already on Mercury')
      await capture(
        page,
        testInfo,
        'mercury-signed-interrupted-continue',
        resume.getByTestId('mercury-migration-plan')
      )
      await resume.getByRole('button', { name: 'Move 1 to Mercury' }).click()
      await expect(reopened.getByTestId('mercury-migration-state')).toContainText(
        'The avatar and bots run on Mercury.',
        { timeout: 60_000 }
      )
      await expect(reopened.getByRole('status')).toHaveCount(0)
      const continued = await diagnostics(page)
      expect(continued.rollout.decision).toBe('migrated')
      // each profile moved exactly once across the two runs; the interrupted one is settled
      expect(continued.runs[0]).toMatchObject({
        phase: 'done',
        slots: [
          { role: 'avatar', result: 'unchanged' },
          { role: 'bot', result: 'moved' }
        ]
      })
      expect(continued.runs[1]).toMatchObject({
        phase: 'done',
        slots: [
          { role: 'avatar', result: 'moved' },
          { role: 'bot', result: 'pending' }
        ]
      })
      await capture(
        page,
        testInfo,
        'mercury-signed-interrupted-continued',
        reopened.getByTestId('mercury-migration-state')
      )

      // moving back restores Claude for both, with each stop confirmed
      await rollBack(page)
      await capture(
        page,
        testInfo,
        'mercury-signed-interrupted-rolled-back',
        reopened.getByTestId('mercury-migration-state')
      )
      const back = await diagnostics(page)
      expect(back.rollout.decision).toBe('rolled-back')
      expect(back.runs[0]).toMatchObject({
        phase: 'done',
        direction: 'to-claude',
        slots: [
          { role: 'avatar', from: 'mercury', to: 'claude', result: 'moved', stopConfirmed: true },
          { role: 'bot', from: 'mercury', to: 'claude', result: 'moved', stopConfirmed: true }
        ]
      })
    } finally {
      await closeElectronAppForE2E(app, { cleanupDaemonsForUserDataDir: profile.userDataDir })
    }
  })
})
