import { mkdir, writeFile } from 'node:fs/promises'
import es from '../../src/renderer/src/i18n/locales/es.json'
import fr from '../../src/renderer/src/i18n/locales/fr.json'
import ja from '../../src/renderer/src/i18n/locales/ja.json'
import ko from '../../src/renderer/src/i18n/locales/ko.json'
import zh from '../../src/renderer/src/i18n/locales/zh.json'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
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

  test('Enable Notifications gates sound, focus suppression, and the test button', async ({
    electronApp,
    quirkyPage
  }) => {
    const hostWindow = await electronApp.browserWindow(quirkyPage)
    expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
      false,
      false
    ])
    await openNotificationSettings(quirkyPage)

    const notificationsSection = quirkyPage.locator('[data-settings-section="notifications"]')
    const enableNotificationsSwitch = notificationsSection.getByRole('switch', {
      name: 'Enable Notifications',
      exact: true
    })
    const suppressWhileFocusedSwitch = notificationsSection.getByRole('switch', {
      name: 'Suppress While Focused',
      exact: true
    })
    const soundSelect = notificationsSection.getByRole('combobox')
    const sendTestButton = notificationsSection.getByRole('button', {
      name: 'Send Test Notification',
      exact: true
    })

    await expect(enableNotificationsSwitch).toBeChecked()
    await expect(suppressWhileFocusedSwitch).toBeEnabled()
    await expect(soundSelect).toBeVisible()
    await expect(soundSelect).toBeEnabled()
    await expect(sendTestButton).toBeVisible()
    await expect(sendTestButton).toBeEnabled()

    const wasSuppressed = (await getSettings(quirkyPage)).notifications.suppressWhenFocused
    await expect(suppressWhileFocusedSwitch).toBeChecked({ checked: wasSuppressed })
    await suppressWhileFocusedSwitch.click()
    await expect(suppressWhileFocusedSwitch).toBeChecked({ checked: !wasSuppressed })
    await expect
      .poll(async () => (await getSettings(quirkyPage)).notifications.suppressWhenFocused)
      .toBe(!wasSuppressed)

    await enableNotificationsSwitch.click()
    await expect(enableNotificationsSwitch).not.toBeChecked()
    await expect(suppressWhileFocusedSwitch).toBeDisabled()
    await expect(soundSelect).toBeDisabled()
    await expect(sendTestButton).toBeDisabled()
    await expect
      .poll(async () => (await getSettings(quirkyPage)).notifications.enabled, {
        timeout: 5_000,
        message: 'master notification setting did not persist after disabling'
      })
      .toBe(false)

    await enableNotificationsSwitch.click()
    await expect(enableNotificationsSwitch).toBeChecked()
    await expect(suppressWhileFocusedSwitch).toBeEnabled()
    await expect(suppressWhileFocusedSwitch).toBeChecked({ checked: !wasSuppressed })
    await expect(soundSelect).toBeEnabled()
    await expect(sendTestButton).toBeEnabled()
    await suppressWhileFocusedSwitch.click()
    await expect(suppressWhileFocusedSwitch).toBeChecked({ checked: wasSuppressed })
    await expect
      .poll(async () => {
        const { enabled, suppressWhenFocused } = (await getSettings(quirkyPage)).notifications
        return { enabled, suppressWhenFocused }
      })
      .toEqual({ enabled: true, suppressWhenFocused: wasSuppressed })
    expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
      false,
      false
    ])
  })
})

test('the workspace mute menu and badge use the selected language', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const row = page.locator(
    `[data-worktree-sidebar] [role="option"][data-worktree-id=${JSON.stringify(worktreeId)}]`
  )
  const surface = row.locator('[data-worktree-card-surface]')
  await expect(surface).toBeVisible()
  const hostWindow = await electronApp.browserWindow(page)
  expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
    false,
    false
  ])

  await mkdir(testInfo.outputPath('appearance-screenshots'), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  const capture = async (name: string) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(
      testInfo.outputPath('appearance-screenshots', `workspace-notification-${name}.png`),
      Buffer.from(data, 'base64')
    )
  }

  try {
    for (const [uiLanguage, catalog] of [
      ['es', es],
      ['fr', fr],
      ['ja', ja],
      ['ko', ko],
      ['zh', zh]
    ] as const) {
      await test.step(uiLanguage, async () => {
        const { SidebarToolbar, WorktreeContextMenu, WorktreeCard } =
          catalog.auto.components.sidebar
        await page.evaluate(
          (uiLanguage) => window.__store!.getState().updateSettingsOrThrow({ uiLanguage }),
          uiLanguage
        )
        await expect(page.locator('[data-workspace-board-trigger]')).toHaveAccessibleName(
          SidebarToolbar['49f62c5665']
        )

        const badge = row.getByRole('img', { name: WorktreeCard.notificationsMuted, exact: true })
        const mute = page.getByRole('menuitem', {
          name: WorktreeContextMenu.muteNotifications,
          exact: true
        })
        const unmute = page.getByRole('menuitem', {
          name: WorktreeContextMenu.unmuteNotifications,
          exact: true
        })
        await expect(badge).toHaveCount(0)
        await surface.click({ button: 'right' })
        await expect(mute).toBeInViewport({ ratio: 1 })
        await mute.click({ trial: true })
        await capture(`${uiLanguage}-mute`)
        await mute.click()
        await expect(badge).toBeInViewport({ ratio: 1 })
        await expect(badge).toHaveAttribute('title', WorktreeCard.notificationsMuted)
        await capture(`${uiLanguage}-badge`)

        await surface.click({ button: 'right' })
        await expect(unmute).toBeInViewport({ ratio: 1 })
        await unmute.click({ trial: true })
        await capture(`${uiLanguage}-unmute`)
        await unmute.click()
        await expect(badge).toHaveCount(0)
        expect(await hostWindow.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([
          false,
          false
        ])
      })
    }
  } finally {
    await cdp.detach()
  }
})
