// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml on the packaged
// e2e app built with the journey's loopback Messages provider. The whole desktop and paired-phone
// journey of #1007 item 2, except Shepherd evidence, which needs a PR the app can observe.
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect, test } from '../helpers/quirky-app'
import { closeElectronAppForE2E } from '../helpers/electron-process-shutdown'
import { createDesktopMobilePairingOffer } from '../helpers/paired-electron-client'
import { pairMobileClient } from '../helpers/paired-mobile-client'
import { waitForSessionReady } from '../helpers/store'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../../src/shared/mercury-learning'
import {
  answerOnPhone,
  botNamed,
  botsListed,
  changes,
  createJourneyRepo,
  expectOnlyAvatarBriefing,
  expectOnlyFixtureCalls,
  holdOnPhone,
  journeyAppEnv,
  learningLoaded,
  newJourneyState,
  onboardRepo,
  openBotSettings,
  pipelineYaml,
  proposalSettles,
  putAvatarOnMercury,
  putBotOnMercury,
  relaunch,
  requireJourneyBuild,
  sayToAvatar,
  setSharedDayLimit,
  switchOn,
  turnAvatarOn
} from './journey-app'
import { pipelineRead, toolAnswer } from './journey-tool-result'
import { call, capture, openAvatarSettings } from './signed-migration-steps'

const state = newJourneyState()

test.use({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  quirkyAppExtraEnv: async ({}, provideFixture) => {
    await provideFixture(await journeyAppEnv(state))
    await state.provider.close()
    for (const cleanup of state.cleanups.splice(0).toReversed()) {
      cleanup()
    }
  },
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  prepareUserData: async ({}, provideFixture) => {
    await provideFixture(async (prepared) => {
      state.profile.userDataDir = prepared.userDataDir
      state.profile.env = prepared.env
    })
  }
})

// the bot's instructions carry this, so its own runs are found in what the provider saw
const TRIAGE_RUN = 'journey-triage-sweep'
const TRIAGE_PLAN = {
  title: 'Set up issue triage for the journey fixture',
  items: [
    {
      key: 'bot',
      operation: 'bot_create',
      args: {
        name: 'Triage',
        instructions: `Label new issues and ask for repro steps (${TRIAGE_RUN}).`
      }
    },
    {
      key: 'pipeline',
      operation: 'pipeline_create',
      args: { id: 'triage', name: 'Triage', starter: 'bug-fix' }
    }
  ]
}
const EDITED_NAME = 'Triage, reviewed'
const SKILL = 'journey-triage'
const DRAFTED = 'Label each new issue.'
const REFINED = 'Label each new issue, then ask for repro steps.'

/** The avatar's skill reviews as the host lists them, in the order Settings shows them. */
async function skillReviews(page: Page): Promise<{ id: string; status: string; stale: boolean }[]> {
  return z
    .object({
      reviews: z.array(z.object({ id: z.string(), status: z.string(), stale: z.boolean() }))
    })
    .parse(await call(page, 'mercuryLearning.skillReviews', { target: { role: 'avatar' } })).reviews
}

/** The avatar's Mercury profile key, as the host lists it; failing when it lists none. */
async function avatarProfileKey(page: Page): Promise<string> {
  const { profiles } = z
    .object({ profiles: z.array(z.looseObject({ role: z.string(), profileKey: z.string() })) })
    .parse(await call(page, 'mercuryProfiles.list', {}))
  const key = profiles.find((profile) => profile.role === 'avatar')?.profileKey ?? ''
  expect(key, "the host lists the avatar's Mercury profile").not.toBe('')
  return key
}

/** Whether the avatar's Mercury profile may take work you didn't send, as the host's spend says. */
async function avatarUnattendedReady(page: Page): Promise<boolean> {
  const key = await avatarProfileKey(page)
  const summary = z
    .object({
      profiles: z.array(z.looseObject({ profileKey: z.string(), unattendedReady: z.boolean() }))
    })
    .parse(await call(page, 'mercurySpend.summary', {}))
  const spend = summary.profiles.find((profile) => profile.profileKey === key)
  if (spend === undefined) {
    throw new Error("the spend summary has no entry for the avatar's profile")
  }
  return spend.unattendedReady
}

/** One review as the host records it, decided or not. */
async function skillReview(page: Page, proposalId?: string): Promise<unknown> {
  return call(page, 'mercuryLearning.skillReview', { target: { role: 'avatar' }, proposalId })
}

function skillMd(body: string): string {
  return `---\nname: ${SKILL}\ndescription: Triage a new issue\n---\n${body}\n`
}

test('configures a direct provider, onboards a repo, builds a triage team, approves from the phone, runs a schedule, reviews a skill and recalls it after a restart', async ({
  electronApp,
  quirkyPage
}, testInfo) => {
  test.setTimeout(45 * 60_000)
  const { provider } = state
  const page = quirkyPage

  await test.step('installs the pinned release on the journey build and onboards a temporary repo', async () => {
    requireJourneyBuild()
    await waitForSessionReady(page)
    const repo = createJourneyRepo(state)
    await onboardRepo(page, repo.path)
  })

  const avatar =
    await test.step('runs the avatar on Mercury with the fixture key and accepted API charges', async () => {
      const profile = await putAvatarOnMercury(page, { run: false })
      await setSharedDayLimit(page, '5')
      const learning = profile.getByTestId('mercury-learning')
      await expect(learning).toBeVisible({ timeout: 30_000 })
      await learningLoaded(learning)
      // an opt-in applies from a chat's next bind, so it comes before the avatar's chat starts
      await switchOn(learning, 'Chats propose skills from finished work')
      await switchOn(learning, 'Chats use approved skills')
      await turnAvatarOn(page)
      await capture(page, testInfo, 'journey-avatar-on-mercury')
      // only the briefing your switch sent when it turned the avatar on has reached the provider
      await expectOnlyAvatarBriefing(provider)
      return profile
    })

  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    await test.step('pairs a phone that can reach the avatar and its learning', async () => {
      const status = await phone.call<{ capabilities: string[] }>('status.get')
      expect(status.capabilities).toEqual(
        expect.arrayContaining([MERCURY_LEARNING_CAPABILITY, MERCURY_LEARNING_PHONE_CAPABILITY])
      )
      expect((await phone.call<{ sessionId: string }>('avatar.thread')).sessionId).toBeTruthy()
    })

    await test.step('creates a triage team from one plan the phone approves exactly once', async () => {
      provider.scriptToolCall('triage-plan', 'quirky_plan_propose', TRIAGE_PLAN)
      const sent = await sayToAvatar(page, provider, 'triage-plan', 'Set up triage here.', 1)
      expect(sent[0]?.tools).toEqual(
        expect.arrayContaining([expect.stringMatching(/quirky_plan_propose$/)])
      )

      const hold = await holdOnPhone(phone, TRIAGE_PLAN.title)
      expect(hold.verified).toBe(true)
      expect(hold.question).toContain('Triage')
      expect(await pipelineYaml(page, 'triage').catch(() => null)).toBeNull()

      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      await expect
        .poll(
          async () =>
            (await changes(page)).find((entry) => entry.title === TRIAGE_PLAN.title)?.status,
          {
            timeout: 120_000
          }
        )
        .toBe('applied')
      await botNamed(page, 'Triage')
      expect(await pipelineYaml(page, 'triage')).toContain('name: Triage')

      // the phone lost the reply and sends its answer again
      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: false }
      })
      expect((await botsListed(page)).filter((bot) => bot.name === 'Triage')).toHaveLength(1)

      await openAvatarSettings(page)
      const section = page.getByTestId('mercury-changes-setting')
      await section.scrollIntoViewIfNeeded()
      const plan = section
        .getByTestId('mercury-change-entry')
        .filter({ hasText: TRIAGE_PLAN.title })
      await expect(plan).toHaveAttribute('data-kind', 'plan')
      await expect(plan.locator('[data-status="applied"]').first()).toBeVisible()
      await capture(page, testInfo, 'journey-triage-plan-applied')
    })

    await test.step('edits the triage pipeline on the exact diff the phone approved, then restores it', async () => {
      const original = await pipelineYaml(page, 'triage')
      expect(original).toMatch(/^name: Triage$/m)
      provider.script('pipeline-edit', ({ toolResults }) => {
        if (toolResults.length === 0) {
          return { tool: 'quirky_pipeline_get', input: { id: 'triage' } }
        }
        if (toolResults.length === 1) {
          const read = pipelineRead(toolResults[0] ?? '', 'triage')
          if ('journey' in read) {
            return { text: read.journey }
          }
          const { rawYaml, revision } = read
          return {
            tool: 'quirky_pipeline_edit_propose',
            input: {
              id: 'triage',
              baseRevision: revision,
              rawYaml: rawYaml.replace(/^name: .*$/m, `name: ${EDITED_NAME}`)
            }
          }
        }
        return { text: `TOOL_RESULT ${toolResults.at(-1) ?? ''}` }
      })
      await sayToAvatar(page, provider, 'pipeline-edit', 'Rename the triage pipeline.', 2)

      const hold = await holdOnPhone(phone, EDITED_NAME)
      expect(hold.verified).toBe(true)
      expect(hold.question).toContain(`name: ${EDITED_NAME}`)
      expect(await pipelineYaml(page, 'triage')).toBe(original)

      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      const edit = await proposalSettles(page, EDITED_NAME, 'applied')
      const edited = original?.replace(/^name: .*$/m, `name: ${EDITED_NAME}`)
      expect(await pipelineYaml(page, 'triage')).toBe(edited)
      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: false }
      })
      expect(await pipelineYaml(page, 'triage')).toBe(edited)

      await openAvatarSettings(page)
      const section = page.getByTestId('mercury-changes-setting')
      await section.scrollIntoViewIfNeeded()
      const entry = section
        .getByTestId('mercury-change-entry')
        .filter({ has: page.locator('[data-status="applied"]') })
        .filter({ hasText: 'triage' })
        .first()
      await entry.getByRole('button', { name: 'Restore' }).click()

      // a restore is a new proposal, which waits for its own approval of the reversed diff
      const restore = await holdOnPhone(phone, EDITED_NAME)
      expect(restore.askId).not.toBe(hold.askId)
      expect(restore.verified).toBe(true)
      expect(await pipelineYaml(page, 'triage')).toBe(edited)
      expect(await answerOnPhone(phone, restore, true)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      await expect.poll(() => pipelineYaml(page, 'triage'), { timeout: 60_000 }).toBe(original)
      expect(
        (await changes(page))
          .flatMap((item) => item.items)
          .find((item) => item.proposalId === edit.proposalId)?.status
      ).toBe('applied')
      await capture(page, testInfo, 'journey-pipeline-restored')
    })

    await test.step('runs the triage bot on Mercury on a schedule you confirmed, unattended', async () => {
      const botId = await botNamed(page, 'Triage')
      await putBotOnMercury(page, provider, 'Triage')

      // the next run falls a few minutes out, so it is a real occurrence of the confirmed schedule
      const due = new Date(Date.now() + 4 * 60_000)
      due.setUTCSeconds(0, 0)
      const minute = due.getUTCMinutes()
      const summary = `every hour at minute ${minute}`
      // a live bot's schedule is proposed on the revision the avatar read, as the tool requires
      provider.script('schedule', ({ toolResults }) => {
        if (toolResults.length === 0) {
          return { tool: 'quirky_bot_get', input: { botId } }
        }
        if (toolResults.length === 1) {
          const read = toolAnswer(toolResults[0] ?? '')
          const bot = read.ok ? read.result.bot : null
          const id = typeof bot === 'object' && bot !== null ? Reflect.get(bot, 'id') : null
          if (!read.ok || id !== botId || typeof read.result.revision !== 'string') {
            return {
              text: `JOURNEY_NO_BOT_READ ${read.ok ? 'other-bot-or-no-revision' : read.code}`
            }
          }
          return {
            tool: 'quirky_bot_schedule_propose',
            input: {
              botId,
              baseRevision: read.result.revision,
              schedule: { rrule: `FREQ=HOURLY;BYMINUTE=${minute}`, timezone: 'UTC', summary }
            }
          }
        }
        return { text: `TOOL_RESULT ${toolResults.at(-1) ?? ''}` }
      })
      const scheduled = await sayToAvatar(
        page,
        provider,
        'schedule',
        'Have Triage sweep issues every hour.',
        2
      )
      const proposed = toolAnswer(
        scheduled.find((turn) => turn.toolResults.length >= 2)?.toolResults[1] ?? ''
      )
      expect(proposed.ok ? 'ok' : proposed.code, 'the schedule proposal was accepted').toBe('ok')
      const hold = await holdOnPhone(phone, summary)
      expect(hold.verified).toBe(true)
      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      await proposalSettles(page, summary, 'applied')

      const again = await openBotSettings(page, 'Triage')
      const schedule = again.getByTestId('bot-settings-schedule')
      await expect(schedule).toContainText(summary)
      expect(Date.now()).toBeLessThan(due.getTime())
      await schedule.getByRole('button', { name: 'Confirm schedule' }).click()
      await expect(schedule.getByRole('button', { name: 'Confirm schedule' })).toHaveCount(0)

      const listed = await call(page, 'mercuryProfiles.list', {})
      const statuses =
        typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'profiles') : []
      const own = Array.isArray(statuses)
        ? statuses.find(
            (entry: unknown) =>
              typeof entry === 'object' && entry !== null && Reflect.get(entry, 'botId') === botId
          )
        : undefined
      const profileKey =
        typeof own === 'object' && own !== null ? Reflect.get(own, 'profileKey') : null
      expect(typeof profileKey, 'the bot has a Mercury profile').toBe('string')
      const spendFor = async () => {
        const summaryResult = await call(page, 'mercurySpend.summary', {})
        const profiles =
          typeof summaryResult === 'object' && summaryResult !== null
            ? Reflect.get(summaryResult, 'profiles')
            : []
        return Array.isArray(profiles)
          ? profiles.find(
              (entry: unknown) =>
                typeof entry === 'object' &&
                entry !== null &&
                Reflect.get(entry, 'profileKey') === profileKey
            )
          : undefined
      }
      expect(await spendFor()).toMatchObject({ unattendedReady: true })
      const settled = async () => {
        const periods = Reflect.get((await spendFor()) ?? {}, 'periods')
        return Array.isArray(periods)
          ? periods.reduce(
              (total: number, period: unknown) =>
                total +
                (typeof period === 'object' && period !== null
                  ? Number(Reflect.get(period, 'settledMicros')) || 0
                  : 0),
              0
            )
          : 0
      }
      const before = await settled()

      // the wake Quirky sent Triage for this occurrence of the confirmed schedule, not any earlier run
      const wake = `[Quirky: your confirmed schedule "${summary}" runs now (`
      const scheduledRuns = () =>
        provider.carrying(TRIAGE_RUN).filter((request) => {
          const from = request.typed.indexOf(wake) + wake.length
          const at =
            from >= wake.length
              ? Date.parse(request.typed.slice(from, request.typed.indexOf(')', from)))
              : Number.NaN
          return at >= due.getTime() && request.at >= due.getTime()
        })
      await provider.unlessProblem(
        expect
          .poll(() => scheduledRuns().length, {
            timeout: 12 * 60_000,
            intervals: [5_000],
            message: 'the confirmed schedule never started a triage run'
          })
          .toBeGreaterThan(0)
      )
      await provider.unlessProblem(
        expect
          .poll(settled, {
            timeout: 60_000,
            message: 'the scheduled run was never metered against the bot’s profile'
          })
          .toBeGreaterThan(before)
      )
      await openBotSettings(page, 'Triage')
      await capture(page, testInfo, 'journey-scheduled-run')
    })

    await test.step('drafts a skill from finished work, refines it on desktop and approves the refinement', async () => {
      provider.scriptToolCall('skill-draft', 'skill_manage', {
        action: 'propose',
        operations: [
          {
            name: SKILL,
            action: 'create',
            files: [{ action: 'put', path: 'SKILL.md', content: skillMd(DRAFTED) }]
          }
        ]
      })
      await sayToAvatar(
        page,
        provider,
        'skill-draft',
        'Make a skill from this finished triage setup.',
        1
      )

      await openAvatarSettings(page)
      const reviews = avatar.getByTestId('mercury-skill-reviews')
      await reviews.scrollIntoViewIfNeeded()
      const row = reviews.getByTestId('mercury-skill-review')
      await expect(row).toHaveCount(1, { timeout: 60_000 })
      const [draft] = await skillReviews(page)
      expect(draft).toMatchObject({ status: 'pending', stale: false })
      await row.getByRole('button', { name: 'Review' }).click()
      const dialog = page.getByRole('dialog', { name: new RegExp(`Review .*${SKILL}`) })
      const change = dialog.getByTestId('mercury-skill-change')
      await expect(change).toContainText(DRAFTED)
      await dialog.getByRole('button', { name: 'Edit' }).click()
      await dialog.getByRole('textbox', { name: 'Edit SKILL.md' }).fill(skillMd(REFINED))
      await dialog.getByRole('button', { name: 'Propose as replacement' }).click()
      await expect(dialog).toBeHidden()

      // the draft stays pending, not stale, beside its replacement until that is approved
      await expect(row).toHaveCount(2, { timeout: 30_000 })
      const proposed = await skillReviews(page)
      const replacement = proposed.find((review) => review.id !== draft?.id)
      expect(proposed.find((review) => review.id === draft?.id)).toMatchObject({ stale: false })
      expect(replacement).toMatchObject({ status: 'pending', stale: false })
      const at = (id?: string) => row.nth(proposed.findIndex((review) => review.id === id))
      await expect(row.filter({ hasText: 'Stale' })).toHaveCount(0)
      await at(replacement?.id).getByRole('button', { name: 'Review' }).click()
      await expect(change).toContainText(REFINED)
      await expect(change).not.toContainText(DRAFTED)
      await dialog.getByRole('button', { name: 'Approve this revision' }).click()
      await expect(dialog).toBeHidden()
      // the list holds only pending reviews, so a decided one leaves it
      await expect(row).toHaveCount(1, { timeout: 30_000 })
      expect(await skillReview(page, replacement?.id)).toMatchObject({ status: 'approved' })
      await expect(row).toContainText('Stale')
      expect(await skillReviews(page)).toEqual([
        expect.objectContaining({ id: draft?.id, status: 'pending', stale: true })
      ])
      await row.getByRole('button', { name: 'Review' }).click()
      await expect(change).toContainText(DRAFTED)
      await expect(dialog.getByRole('button', { name: 'Approve this revision' })).toBeDisabled()
      await dialog.getByRole('button', { name: 'Reject' }).click()
      await expect(dialog).toBeHidden()
      await expect(row).toHaveCount(0, { timeout: 30_000 })
      expect(await skillReview(page, draft?.id)).toMatchObject({ status: 'rejected' })
      await capture(page, testInfo, 'journey-skill-approved')
    })

    await test.step('recalls the reviewed skill after a restart, reached by the same paired phone', async () => {
      // the scheduled Triage bot may run on its own; the avatar may not
      const avatarSent = () =>
        provider.requests.filter((request) => !request.body.includes('You are Triage, a bot'))
      const sentBefore = avatarSent().length
      const thread = (await phone.call<{ sessionId: string }>('avatar.thread')).sessionId
      expect(thread, 'the phone reaches an avatar thread before the restart').toBeTruthy()
      const profileKey = await avatarProfileKey(page)
      const { app, page: reopened } = await relaunch(state, electronApp)
      try {
        // each phone request opens a fresh socket, so this is the pairing from before the restart
        expect((await phone.call<{ sessionId: string }>('avatar.thread')).sessionId).toBe(thread)
        await openAvatarSettings(reopened)
        // the avatar may reattach its live chat, on the same profile, but spends nothing unasked
        await turnAvatarOn(reopened)
        expect(await avatarProfileKey(reopened)).toBe(profileKey)
        expect(await avatarUnattendedReady(reopened)).toBe(false)
        expect(avatarSent().length, 'the restart reached the provider').toBe(sentBefore)
        provider.scriptToolCall('skill-recall', 'skill_view', { name: `managed:${SKILL}` })
        const sent = await sayToAvatar(
          reopened,
          provider,
          'skill-recall',
          'Triage the next issue with the skill.',
          1
        )
        const recalled =
          sent.find((request) => request.toolResults.length > 0)?.toolResults[0] ?? ''
        expect(recalled).toContain(REFINED)
        expect(recalled).not.toContain(DRAFTED)
        expect(
          avatarSent()
            .slice(sentBefore)
            .map((request) => request.scenario)
        ).toEqual(sent.map(() => 'skill-recall'))
        await capture(reopened, testInfo, 'journey-skill-recalled')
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
