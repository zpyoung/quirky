import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test.use({ seedTestRepo: false })

test('shows the terminal host limit in Terminal settings', async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)
  await quirkyPage.getByRole('button', { name: 'Account', exact: true }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await quirkyPage.getByRole('button', { name: 'Terminal', exact: true }).click()
  const limit = quirkyPage.getByRole('spinbutton', { name: 'Maximum running terminals' })
  await expect(limit).toBeVisible()
  await expect(limit).toHaveValue(/^[1-9]\d*$/)
})
