import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test('rejects a non-Web Store source in Browser settings', async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)
  await quirkyPage.evaluate(() => {
    const state = window.__store?.getState()
    state?.openSettingsTarget({
      pane: 'browser',
      repoId: null,
      sectionId: 'browser-extensions'
    })
    state?.openSettingsPage()
  })
  const link = quirkyPage.getByLabel('Chrome Web Store link or ID')
  await link.fill('https://example.invalid/detail/abcdefghijklmnopabcdefghijklmnop')
  await quirkyPage.getByRole('button', { name: 'Review extension' }).click()
  await expect(quirkyPage.getByText('Enter a Chrome Web Store extension link or ID.')).toBeVisible()
  await expect(quirkyPage.getByRole('dialog', { name: 'Install browser extension?' })).toHaveCount(
    0
  )
})
