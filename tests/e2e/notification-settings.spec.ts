import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import type { GlobalSettings } from '../../src/shared/global-settings-types'

async function getSettings(
  page: Parameters<typeof waitForSessionReady>[0]
): Promise<GlobalSettings> {
  return page.evaluate(() => window.api.settings.get())
}

async function openNotificationSettings(
  page: Parameters<typeof waitForSessionReady>[0]
): Promise<void> {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    state.openSettingsTarget({ pane: 'notifications', repoId: null })
    state.openSettingsPage()
  })
  await expect(page.getByPlaceholder('Search settings')).toBeVisible({ timeout: 10_000 })
  const featureTipDialog = page.getByRole('dialog', { name: 'Voice Dictation is here' })
  if (await featureTipDialog.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'Maybe Later' }).click()
  }
  await expect(
    page
      .locator('[data-settings-section="notifications"]')
      .getByRole('heading', { name: 'Notifications', exact: true })
  ).toBeInViewport({ timeout: 10_000 })
}

test.describe('Notification settings', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
  })

  test('can be toggled from settings and disables child controls', async ({ quirkyPage }) => {
    await openNotificationSettings(quirkyPage)

    const notificationsSection = quirkyPage.locator('[data-settings-section="notifications"]')
    const enableNotificationsSwitch = notificationsSection.getByRole('switch', {
      name: 'Enable Notifications'
    })
    const suppressWhileFocusedSwitch = notificationsSection.getByRole('switch', {
      name: 'Suppress While Focused'
    })
    const sendTestButton = notificationsSection.getByRole('button', {
      name: 'Send Test Notification'
    })

    await expect(enableNotificationsSwitch).toHaveAttribute('aria-checked', 'true')
    await expect(suppressWhileFocusedSwitch).toBeEnabled()
    await expect(sendTestButton).toBeEnabled()

    const wasSuppressed = (await getSettings(quirkyPage)).notifications.suppressWhenFocused
    await suppressWhileFocusedSwitch.click()
    await expect
      .poll(() => getSettings(quirkyPage).then((s) => s.notifications.suppressWhenFocused))
      .toBe(!wasSuppressed)

    await enableNotificationsSwitch.click()
    await expect(enableNotificationsSwitch).toHaveAttribute('aria-checked', 'false')
    await expect(suppressWhileFocusedSwitch).toBeDisabled()
    await expect(sendTestButton).toBeDisabled()
    await expect
      .poll(async () => (await getSettings(quirkyPage)).notifications.enabled, {
        timeout: 5_000,
        message: 'master notification setting did not persist after disabling'
      })
      .toBe(false)

    await enableNotificationsSwitch.click()
    await expect(suppressWhileFocusedSwitch).toBeEnabled()
    await expect(sendTestButton).toBeEnabled()
    await expect.poll(() => getSettings(quirkyPage).then((s) => s.notifications.enabled)).toBe(true)
  })
})
