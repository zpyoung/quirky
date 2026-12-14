// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml on the packaged
// e2e app built with the journey's loopback Messages provider. A phone approval never applies a
// change whose record moved, whose proposer may no longer make it, or that was already applied.
import type { Page } from '@stablyai/playwright-test'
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
  journeyAppEnv,
  newJourneyState,
  pipelineYaml,
  proposalSettles,
  putAvatarOnMercury,
  relaunch,
  requireJourneyBuild,
  sayToAvatar,
  setSharedDayLimit
} from './journey-app'
import type { JourneyMessagesProvider } from './journey-messages-provider'
import { turnAvatarOff, turnAvatarOn } from './journey-avatar'
import { chooseMercuryEngine } from './signed-mercury-choice'
import { pipelineRead } from './journey-tool-result'
import { call, capture, openAvatarSettings } from './signed-migration-steps'

const state = newJourneyState()

test.use({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  quirkyAppExtraEnv: async ({}, provideFixture) => {
    await provideFixture(await journeyAppEnv(state))
    await state.provider.close()
  },
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  prepareUserData: async ({}, provideFixture) => {
    await provideFixture(async (prepared) => {
      state.profile.userDataDir = prepared.userDataDir
      state.profile.env = prepared.env
    })
  }
})

const PIPELINE = 'approvals'

function renamed(yaml: string, name: string): string {
  return yaml.replace(/^name: .*$/m, `name: ${name}`)
}

/** Scripts `scenario` to read the pipeline and propose it renamed to `name` on that revision. */
function scriptRename(provider: JourneyMessagesProvider, scenario: string, name: string): void {
  provider.script(scenario, ({ toolResults }) => {
    if (toolResults.length === 0) {
      return { tool: 'quirky_pipeline_get', input: { id: PIPELINE } }
    }
    if (toolResults.length === 1) {
      const read = pipelineRead(toolResults[0] ?? '', PIPELINE)
      if ('journey' in read) {
        return { text: read.journey }
      }
      return {
        tool: 'quirky_pipeline_edit_propose',
        input: { id: PIPELINE, baseRevision: read.revision, rawYaml: renamed(read.rawYaml, name) }
      }
    }
    return { text: `TOOL_RESULT ${toolResults.at(-1) ?? ''}` }
  })
}

async function proposeRename(page: Page, scenario: string, name: string): Promise<void> {
  scriptRename(state.provider, scenario, name)
  await sayToAvatar(page, state.provider, scenario, `Rename the ${PIPELINE} pipeline.`, 2)
}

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
    await test.step('creates the pipeline the cases edit, on the phone’s approval', async () => {
      provider.scriptToolCall('create', 'quirky_pipeline_create_propose', {
        id: PIPELINE,
        name: 'Approvals',
        starter: 'bug-fix'
      })
      await sayToAvatar(page, provider, 'create', 'Add an approvals pipeline.', 1)
      const hold = await holdOnPhone(phone, PIPELINE)
      expect(await answerOnPhone(phone, hold, true)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      await expect
        .poll(() => pipelineYaml(page, PIPELINE).catch(() => null), { timeout: 60_000 })
        .toContain('name: Approvals')
    })

    await test.step('a phone approval of a change whose pipeline you edited since is stale and changes nothing', async () => {
      await proposeRename(page, 'stale', 'Approvals, by Mercury')
      const hold = await holdOnPhone(phone, 'Approvals, by Mercury')
      // you save your own edit in the pipeline editor while the proposal waits
      const before = (await pipelineYaml(page, PIPELINE)) ?? ''
      const byHand = renamed(before, 'Approvals, by hand')
      await call(page, 'pipeline.saveYaml', { id: PIPELINE, rawYaml: byHand })
      expect(await pipelineYaml(page, PIPELINE)).toBe(byHand)

      await answerOnPhone(phone, hold, true)
      await proposalSettles(page, 'Approvals, by Mercury', 'stale')
      expect(await pipelineYaml(page, PIPELINE)).toBe(byHand)

      await openAvatarSettings(page)
      const section = page.getByTestId('mercury-changes-setting')
      await section.scrollIntoViewIfNeeded()
      await expect(section.locator('[data-status="stale"]').first()).toHaveText(
        'Changed since proposed'
      )
      await capture(page, testInfo, 'journey-stale-approval')
    })

    await test.step('a phone approval after the avatar left Mercury is refused and changes nothing', async () => {
      await proposeRename(page, 'policy', 'Approvals, second try')
      const hold = await holdOnPhone(phone, 'Approvals, second try')
      const before = await pipelineYaml(page, PIPELINE)

      await openAvatarSettings(page)
      // leaving Mercury with the avatar on would start it on Claude, which this lane never calls
      await turnAvatarOff(page)
      const engine = page.locator('#avatar-engine')
      await engine.click()
      await page.getByRole('option', { name: 'Claude' }).click()
      await expect(engine).toContainText('Claude', { timeout: 15_000 })

      await answerOnPhone(phone, hold, true)
      await proposalSettles(page, 'Approvals, second try', 'refused')
      expect(await pipelineYaml(page, PIPELINE)).toBe(before)

      await chooseMercuryEngine(page, engine, 'Run the avatar on Mercury?')
      await expect(
        page.getByTestId('mercury-profile-avatar').getByTestId('mercury-profile-readiness')
      ).toContainText('Ready', { timeout: 180_000 })
      await turnAvatarOn(page)
    })

    await test.step('two answers at once apply one change, and a resend after a restart applies none', async () => {
      await proposeRename(page, 'once', 'Approvals, once')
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
      expect(committed.toSorted()).toEqual([false, true])
      const applied = await proposalSettles(page, 'Approvals, once', 'applied')
      const after = await pipelineYaml(page, PIPELINE)
      expect(after).toContain('name: Approvals, once')

      const { app, page: reopened } = await relaunch(state, electronApp)
      try {
        const resent = await answerOnPhone(phone, hold, true)
        expect(resent).not.toMatchObject({ ok: true, result: { committed: true } })
        expect(await pipelineYaml(reopened, PIPELINE)).toBe(after)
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
