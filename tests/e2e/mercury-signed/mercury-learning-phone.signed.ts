// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml on the packaged
// e2e app built with the journey's loopback Messages provider.
import { z } from 'zod'
import { expect, test } from '../helpers/quirky-app'
import { createDesktopMobilePairingOffer } from '../helpers/paired-electron-client'
import { pairMobileClient } from '../helpers/paired-mobile-client'
import { waitForSessionReady } from '../helpers/store'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../../src/shared/mercury-learning'
import {
  createJourneyRepo,
  expectOnlyAvatarBriefing,
  expectOnlyFixtureCalls,
  journeyFixtures,
  learningLoaded,
  newJourneyState,
  onboardRepo,
  putAvatarOnMercury,
  requireJourneyBuild,
  sayToAvatar,
  setSharedDayLimit,
  switchOn,
  turnAvatarOn
} from './journey-app'
import { call, capture } from './signed-migration-steps'

const state = newJourneyState()
test.use(journeyFixtures(state))

const avatar = { role: 'avatar' } as const
const scope = { target: 'user' } as const
const SKILL = 'phone-deploy'
const FIRST = 'Check the deploy log.'
const SECOND = 'Deploy on Fridays only.'

function skillMd(body: string): string {
  return `---\nname: ${SKILL}\ndescription: Ship a deploy\n---\n${body}\n`
}

const NoteWrite = z.object({
  entry: z.object({ id: z.string(), text: z.string() }),
  revision: z.number()
})
const NoteScope = z.object({
  revision: z.number(),
  entries: z.array(z.object({ id: z.string(), text: z.string() }))
})
const ReviewSummary = z.object({
  id: z.string(),
  revision: z.string(),
  status: z.string(),
  skills: z.array(z.string())
})
const History = z.object({
  name: z.string(),
  current: z.number(),
  revisions: z.array(z.object({ revision: z.number() }))
})

/** Approves the one pending skill review on the desktop, as you would after reading it. */
async function approvePending(page: Parameters<typeof call>[0]): Promise<void> {
  const { reviews } = z
    .object({ reviews: z.array(ReviewSummary) })
    .parse(await call(page, 'mercuryLearning.skillReviews', { target: avatar }))
  const pending = reviews.filter((review) => review.status === 'pending')
  expect(pending.map((review) => review.skills)).toEqual([[SKILL]])
  const review = ReviewSummary.parse(
    await call(page, 'mercuryLearning.skillReview', { target: avatar, proposalId: pending[0]?.id })
  )
  await call(page, 'mercuryLearning.skillDecide', {
    target: avatar,
    proposalId: review.id,
    expectedRevision: review.revision,
    approve: true
  })
}

test('a paired phone corrects a real note and restores a real skill revision on the signed owner, never exports, until revoked', async ({
  quirkyPage
}, testInfo) => {
  test.setTimeout(30 * 60_000)
  const { provider } = state
  const page = quirkyPage
  requireJourneyBuild()
  await waitForSessionReady(page)
  await onboardRepo(page, createJourneyRepo(state).path)
  const profile = await putAvatarOnMercury(page, { run: false })
  await setSharedDayLimit(page, '5')
  const learning = profile.getByTestId('mercury-learning')
  await expect(learning).toBeVisible({ timeout: 30_000 })
  await learningLoaded(learning)
  // an opt-in applies from a chat's next bind, so it comes before the avatar's chat starts
  await switchOn(learning, 'Chats propose skills from finished work')
  await switchOn(learning, 'Chats use approved skills')
  await turnAvatarOn(page)
  await expectOnlyAvatarBriefing(provider)

  // every record below lives in the signed owner's own store: a note you wrote, and a skill a chat
  // drafted twice and you approved twice
  const added = NoteWrite.parse(
    await call(page, 'mercuryLearning.noteAdd', { target: avatar, scope, text: 'Prefers spaces' })
  )
  provider.scriptToolCall('phone-skill-one', 'skill_manage', {
    action: 'propose',
    operations: [
      {
        name: SKILL,
        action: 'create',
        files: [{ action: 'put', path: 'SKILL.md', content: skillMd(FIRST) }]
      }
    ]
  })
  await sayToAvatar(page, provider, 'phone-skill-one', 'Make a skill from this finished deploy.', 1)
  await approvePending(page)
  provider.scriptToolCall('phone-skill-two', 'skill_manage', {
    action: 'propose',
    operations: [
      {
        name: SKILL,
        action: 'edit',
        expected_revision: 1,
        files: [{ action: 'put', path: 'SKILL.md', content: skillMd(SECOND) }]
      }
    ]
  })
  await sayToAvatar(page, provider, 'phone-skill-two', 'Refine the deploy skill.', 1)
  await approvePending(page)

  const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
  try {
    const status = await phone.call<{ capabilities: string[] }>('status.get')
    expect(status.capabilities).toEqual(
      expect.arrayContaining([MERCURY_LEARNING_CAPABILITY, MERCURY_LEARNING_PHONE_CAPABILITY])
    )

    const corrected = NoteWrite.parse(
      await phone.call(
        'mercuryLearning.noteCorrect',
        {
          target: avatar,
          scope,
          entryId: added.entry.id,
          expectedRevision: added.revision,
          text: 'Prefers tabs'
        },
        60_000
      )
    )
    expect(corrected.entry.text).toBe('Prefers tabs')
    expect(corrected.revision).toBeGreaterThan(added.revision)
    const notes = NoteScope.parse(
      await call(page, 'mercuryLearning.notesList', { target: avatar, scope })
    )
    expect(notes.entries.map((entry) => entry.text)).toContain('Prefers tabs')
    expect(notes.entries.map((entry) => entry.text)).not.toContain('Prefers spaces')
    // the file moved past the revision this correction names, so the owner refuses it
    expect(
      await phone.request(
        'mercuryLearning.noteCorrect',
        {
          target: avatar,
          scope,
          entryId: corrected.entry.id,
          expectedRevision: added.revision,
          text: 'Prefers neither'
        },
        60_000
      )
    ).toMatchObject({ ok: false })

    const history = History.parse(
      await phone.call('mercuryLearning.skillHistory', { target: avatar, name: SKILL }, 60_000)
    )
    expect(history.current).toBe(2)
    expect(history.revisions.map((entry) => entry.revision)).toEqual(expect.arrayContaining([1, 2]))
    const restore = ReviewSummary.parse(
      await phone.call(
        'mercuryLearning.skillRestore',
        { target: avatar, name: SKILL, revision: 1 },
        60_000
      )
    )
    // a restore from the phone waits for your review like any change; nothing moved yet
    expect(restore).toMatchObject({ status: 'pending', skills: [SKILL] })
    await approvePending(page)
    provider.scriptToolCall('phone-skill-use', 'skill_view', { name: `managed:${SKILL}` })
    const sent = await sayToAvatar(page, provider, 'phone-skill-use', 'Run the deploy skill.', 1)
    const viewed = sent.find((request) => request.toolResults.length > 0)?.toolResults[0] ?? ''
    expect(viewed).toContain(FIRST)
    expect(viewed).not.toContain(SECOND)
    await capture(page, testInfo, 'mercury-learning-phone-restored')

    expect(
      await phone.request('mercuryLearning.skillShare', {
        source: avatar,
        destination: avatar,
        name: SKILL,
        revision: 1
      })
    ).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(await phone.request('mercuryLearning.notesExport', { target: avatar })).toMatchObject({
      ok: false,
      error: {
        code: 'forbidden',
        message: "Method 'mercuryLearning.notesExport' is not available to mobile clients"
      }
    })
    expect(
      await phone.request('mercuryLearning.skillEdit', {
        target: avatar,
        proposalId: restore.id,
        files: [{ action: 'put', path: 'SKILL.md', content: 'x' }]
      })
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    const revoked = await page.evaluate(async () => {
      const { devices } = await window.api.mobile.listDevices()
      const newest = [...devices].sort((a, b) => b.pairedAt - a.pairedAt)[0]
      return newest
        ? (await window.api.mobile.revokeDevice({ deviceId: newest.deviceId })).revoked
        : false
    })
    expect(revoked).toBe(true)
    const afterRevoke = await phone
      .request(
        'mercuryLearning.noteCorrect',
        {
          target: avatar,
          scope,
          entryId: corrected.entry.id,
          expectedRevision: corrected.revision,
          text: 'Prefers tabs, always'
        },
        15_000
      )
      .catch((error: unknown) => ({ ok: false, thrown: String(error) }))
    expect(afterRevoke).toMatchObject({ ok: false })
    expect(afterRevoke).not.toMatchObject({ error: { code: 'unavailable' } })
    // the revoked phone changed nothing
    const kept = NoteScope.parse(
      await call(page, 'mercuryLearning.notesList', { target: avatar, scope })
    )
    expect(kept.entries.map((entry) => entry.text)).toContain('Prefers tabs')
    expect(kept.entries.map((entry) => entry.text)).not.toContain('Prefers tabs, always')
    expectOnlyFixtureCalls(provider)
  } finally {
    phone.dispose()
  }
})
