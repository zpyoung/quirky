import { dirname } from 'node:path'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { AvatarDeliveryStore } from '../../src/main/avatar/avatar-delivery-store'
import { getActiveProfileStateLocation } from '../../src/main/persistence/profile-state/profile-state-active-location'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import { decodePairingOffer } from '../../src/shared/pairing'
import { sendRemoteRuntimeRequest } from '../../src/shared/remote-runtime-client'
import { createRuntimeDesktopPairingOffer } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test.use({
  quirkyAppExtraEnv: { QUIRKY_TELEMETRY_DISABLED: '1', QUIRKY_DIAGNOSTICS_DISABLED: '1' }
})

test('the owner Settings switch resumes inbox work on each enable without a restart', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await page.setViewportSize({ width: 1200, height: 850 })
  await page.evaluate(async () => {
    const store = window.__store?.getState()
    if (!store?.settings) {
      throw new Error('Fixture settings are not loaded')
    }
    // An ineligible engine exercises the owner lifecycle without launching any provider.
    await store.updateSettings({
      avatar: { enabled: false, engine: { agent: 'codex', model: null }, fallback: null },
      notifications: { ...store.settings.notifications, enabled: false }
    })
    store.openSettingsTarget({ pane: 'avatar', repoId: null })
    store.openSettingsPage()
  })
  const section = page.getByTestId('avatar-settings')
  const toggle = section.getByRole('switch', { name: 'Run the avatar' })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')

  const profile = getActiveProfileStateLocation(
    await electronApp.evaluate(({ app }) => app.getPath('userData'))
  )
  if (!profile) {
    throw new Error('Fixture has no active profile')
  }
  const db = new AvatarDatabase(dirname(profile.dataFile))
  try {
    const batches = new AvatarDeliveryStore(db)
    batches.insertSendingBatch('fixture-first-enable', ['purged-fixture-item'])
    const offer = await createRuntimeDesktopPairingOffer(page)
    const peer = pairedRuntimeConnectionFromOffer(decodePairingOffer(offer.pairingUrl))
    expect(
      await sendRemoteRuntimeRequest(peer, 'avatar.setEnabled', { enabled: true }, 15_000)
    ).toMatchObject({ ok: false, error: { data: { reason: 'caller_not_allowed' } } })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(batches.getBatch('fixture-first-enable')?.state).toBe('sending')
    await section.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'avatar-inbox-toggle-off.png'),
      animations: 'disabled'
    })

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => batches.getBatch('fixture-first-enable')?.state).toBe('sent')
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(toggle).toBeEnabled()

    batches.insertSendingBatch('fixture-second-enable', ['another-purged-fixture-item'])
    expect(batches.getBatch('fixture-second-enable')?.state).toBe('sending')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => batches.getBatch('fixture-second-enable')?.state).toBe('sent')
    await expect(toggle).toBeEnabled()
    await section.screenshot({
      path: testInfo.outputPath('appearance-screenshots', 'avatar-inbox-toggle-reenabled.png'),
      animations: 'disabled'
    })
  } finally {
    db.close()
  }
})
