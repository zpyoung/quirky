import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('does not offer to import browser data when no source profiles are available', async ({
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(() => {
    const state = window.__store?.getState()
    state?.openSettingsTarget({
      pane: 'browser',
      repoId: null,
      sectionId: 'browser-session-cookies'
    })
    state?.openSettingsPage()
  })
  await quirkyPage.getByRole('button', { name: 'Import Browser Data…' }).click()
  const dialog = quirkyPage.getByRole('dialog', { name: 'Import Browser Data' })
  await expect(
    dialog.getByText('No browser profiles with history or cookies were found on this computer.')
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
  await test
    .info()
    .attach('browser-data-import-empty', {
      body: await quirkyPage.screenshot(),
      contentType: 'image/png'
    })
})
