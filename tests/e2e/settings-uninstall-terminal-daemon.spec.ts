import { expect, test } from './helpers/quirky-app'
import { dismissTransientAnnouncement } from './helpers/ssh-config-host-picker'

test('shows the local terminal daemon in the uninstall preview before confirmation', async ({
  quirkyPage
}) => {
  await quirkyPage.evaluate(async () => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Settings store is unavailable')
    }
    await state.updateSettings({ uiLanguage: 'en' })
    state.openSettingsTarget({ pane: 'advanced', repoId: null })
    state.openSettingsPage()
  })
  await dismissTransientAnnouncement(quirkyPage)
  const preview = quirkyPage.getByRole('button', { name: /Uninstall Quirky/ })
  await expect(preview).toContainText('the local terminal daemon')
  await preview.click()
  await expect(quirkyPage.getByText('Local terminal daemon', { exact: true })).toBeVisible()
  await expect(quirkyPage.getByRole('button', { name: 'Uninstall', exact: true })).toBeEnabled()
})
