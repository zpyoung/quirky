// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml on the packaged
// e2e app built with the journey's loopback Messages provider. A phone approval never applies a
// change whose record moved, whose proposer may no longer make it, or that was already applied.
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { createDesktopMobilePairingOffer } from '../helpers/paired-electron-client'
import { pairMobileClient } from '../helpers/paired-mobile-client'
import { waitForSessionReady } from '../helpers/store'
import {
  answerOnPhone,
  changes,
  expectOnlyFixtureCalls,
  holdOnPhone,
  journeyFixtures,
  newJourneyState,
  botNamed,
  botNameById,
  proposeBotRename,
  proposalSettles,
  putAvatarOnMercury,
  relaunch,
  requireJourneyBuild,
  sayToAvatar,
  setSharedDayLimit
} from './journey-app'
import { turnAvatarOff, turnAvatarOn } from './journey-avatar'
import { chooseMercuryEngine } from './signed-mercury-choice'
import { call, capture, openAvatarSettings } from './signed-migration-steps'

const state = newJourneyState()

test.use(journeyFixtures(state))

test('refuses a stale phone approval, an approval after the policy changed, and a second application', async ({
  electronApp,
  quirkyPage
}, testInfo) => {
  test.setTimeout(30 * 60_000)
  const { provider } = state
  const page = quirkyPage
  requireJourneyBuild()
  await waitForSessionReady(page)
  await putAvatarOnMercury(page)
  await setSharedDayLimit(page, '5')
  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    const botId =
      await test.step('creates the bot the cases edit, on the phone’s approval', async () => {
        provider.scriptToolCall('create', 'quirky_bot_create_propose', {
          name: 'Approvals',
          instructions: 'Review changes approved by the owner.'
        })
        await sayToAvatar(page, provider, 'create', 'Add an Approvals bot.', 1)
        const hold = await holdOnPhone(phone, 'Approvals')
        expect(await answerOnPhone(phone, hold, true)).toMatchObject({
          ok: true,
          result: { committed: true }
        })
        await expect
          .poll(() => botNamed(page, 'Approvals').catch(() => null), { timeout: 60_000 })
          .toBeTruthy()
        return botNamed(page, 'Approvals')
      })

    await test.step('a phone approval of a change whose bot you edited since is stale and changes nothing', async () => {
      await proposeBotRename(page, provider, 'stale', botId, 'Approvals, by Mercury')
      const hold = await holdOnPhone(phone, 'Approvals, by Mercury')
      const byHand = 'Approvals, by hand'
      await call(page, 'bots.update', { botId, name: byHand })
      expect(await botNameById(page, botId)).toBe(byHand)

      await answerOnPhone(phone, hold, true)
      await proposalSettles(page, 'Approvals, by Mercury', 'stale')
      expect(await botNameById(page, botId)).toBe(byHand)

      await openAvatarSettings(page)
      const section = page.getByTestId('mercury-changes-setting')
      await section.scrollIntoViewIfNeeded()
      await expect(section.locator('[data-status="stale"]').first()).toHaveText(
        'Changed since proposed'
      )
      await capture(page, testInfo, 'journey-stale-approval')
    })

    await test.step('a phone approval after the avatar left Mercury is refused and changes nothing', async () => {
      await proposeBotRename(page, provider, 'policy', botId, 'Approvals, second try')
      const hold = await holdOnPhone(phone, 'Approvals, second try')
      const before = await botNameById(page, botId)

      await openAvatarSettings(page)
      // leaving Mercury with the avatar on would start it on Claude, which this lane never calls
      await turnAvatarOff(page)
      const engine = page.locator('#avatar-engine')
      await engine.click()
      await page.getByRole('option', { name: 'Claude' }).click()
      await expect(engine).toContainText('Claude', { timeout: 15_000 })

      await answerOnPhone(phone, hold, true)
      await proposalSettles(page, 'Approvals, second try', 'refused')
      expect(await botNameById(page, botId)).toBe(before)

      await chooseMercuryEngine(page, engine, 'Run the avatar on Mercury?')
      await expect(
        page.getByTestId('mercury-profile-avatar').getByTestId('mercury-profile-readiness')
      ).toContainText('Ready', { timeout: 180_000 })
      await turnAvatarOn(page)
    })

    await test.step('two answers at once apply one change, and a resend after a restart applies none', async () => {
      await proposeBotRename(page, provider, 'once', botId, 'Approvals, once')
      const hold = await holdOnPhone(phone, 'Approvals, once')
      const replies = await Promise.all([
        answerOnPhone(phone, hold, true),
        answerOnPhone(phone, hold, true)
      ])
      const committed = replies.map((reply) =>
        reply.ok && typeof reply.result === 'object' && reply.result !== null
          ? Reflect.get(reply.result, 'committed')
          : null
      )
      expect(committed.sort()).toEqual([false, true])
      const applied = await proposalSettles(page, 'Approvals, once', 'applied')
      const after = await botNameById(page, botId)
      expect(after).toBe('Approvals, once')

      const { app, page: reopened } = await relaunch(state, electronApp)
      try {
        const resent = await answerOnPhone(phone, hold, true)
        expect(resent).not.toMatchObject({ ok: true, result: { committed: true } })
        expect(await botNameById(reopened, botId)).toBe(after)
        const items = (await changes(reopened))
          .flatMap((entry) => entry.items)
          .filter((item) => item.change.join('\n').includes('Approvals, once'))
        expect(items.map((item) => [item.proposalId, item.status])).toEqual([
          [applied.proposalId, 'applied']
        ])
        expectOnlyFixtureCalls(provider)
      } finally {
        await closeElectronAppForE2E(app, {
          cleanupDaemonsForUserDataDir: state.profile.userDataDir
        })
      }
    })
  } finally {
    phone.dispose()
  }
})
