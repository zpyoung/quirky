// Signed-qualification lane only: the mercury-signed-qualification project in
// tests/playwright.config.ts, run by .github/workflows/mercury-signed-qualification.yml.
import { expect, test } from '../helpers/quirky-app'
import { createDesktopMobilePairingOffer } from '../helpers/paired-electron-client'
import { pairMobileClient } from '../helpers/paired-mobile-client'
import { waitForSessionReady } from '../helpers/store'
import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../../src/shared/mercury-learning'
import { requireMercuryChoice } from './signed-mercury-choice'

const avatar = { role: 'avatar' }
const correction = {
  target: avatar,
  scope: { target: 'user' },
  entryId: 'sha256:a',
  expectedRevision: 1,
  text: 'Prefers tabs'
}

test('a paired phone reaches note correction and skill history, restore and share, never export, until revoked', async ({
  quirkyPage
}) => {
  test.setTimeout(180_000)
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'avatar', repoId: null })
    state.openSettingsPage()
  })
  const featureTip = quirkyPage.getByRole('dialog', { name: 'Voice Dictation is here' })
  if (await featureTip.isVisible().catch(() => false)) {
    await quirkyPage.getByRole('button', { name: 'Maybe Later' }).click()
  }
  await requireMercuryChoice(quirkyPage)
  const engine = quirkyPage.locator('#avatar-engine')
  await engine.scrollIntoViewIfNeeded()
  await engine.click()
  await quirkyPage.getByRole('option', { name: 'Mercury (preview)' }).click()
  await quirkyPage
    .getByRole('dialog', { name: 'Run the avatar on Mercury?' })
    .getByRole('button', { name: 'Switch to Mercury' })
    .click()
  await expect(quirkyPage.getByTestId('mercury-learning')).toBeVisible({ timeout: 15_000 })

  const phone = pairMobileClient(await createDesktopMobilePairingOffer(quirkyPage))
  try {
    const status = await phone.call<{ capabilities: string[] }>('status.get')
    expect(status.capabilities).toEqual(
      expect.arrayContaining([MERCURY_LEARNING_CAPABILITY, MERCURY_LEARNING_PHONE_CAPABILITY])
    )

    // the profile has no key or consent yet, so its owner can't start: each call reaches the host
    // and is refused there
    const reached = [
      ['mercuryLearning.noteCorrect', correction],
      ['mercuryLearning.skillHistory', { target: avatar, name: 'deploy' }],
      ['mercuryLearning.skillRestore', { target: avatar, name: 'deploy', revision: 1 }]
    ] as const
    for (const [method, params] of reached) {
      expect(await phone.request(method, params, 60_000), method).toMatchObject({
        ok: false,
        error: { code: 'unavailable' }
      })
    }
    expect(
      await phone.request('mercuryLearning.skillShare', {
        source: avatar,
        destination: avatar,
        name: 'deploy',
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
        proposalId: 'review-1',
        files: [{ action: 'put', path: 'SKILL.md', content: 'x' }]
      })
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    const revoked = await quirkyPage.evaluate(async () => {
      const { devices } = await window.api.mobile.listDevices()
      const newest = [...devices].sort((a, b) => b.pairedAt - a.pairedAt)[0]
      return newest
        ? (await window.api.mobile.revokeDevice({ deviceId: newest.deviceId })).revoked
        : false
    })
    expect(revoked).toBe(true)
    const afterRevoke = await phone
      .request('mercuryLearning.noteCorrect', correction, 15_000)
      .catch((error: unknown) => ({ ok: false, thrown: String(error) }))
    expect(afterRevoke).toMatchObject({ ok: false })
    expect(afterRevoke).not.toMatchObject({ error: { code: 'unavailable' } })
  } finally {
    phone.dispose()
  }
})
