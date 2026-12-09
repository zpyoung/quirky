import { test, expect } from './helpers/quirky-app'
import { pressShortcut } from './helpers/shortcuts'
import { waitForSessionReady } from './helpers/store'

test.describe('Settings sidebar search on the Shortcuts pane', () => {
  test('pane-title-only query keeps rows visible and local search usable', async ({
    quirkyPage
  }) => {
    await waitForSessionReady(quirkyPage)

    await quirkyPage.evaluate(async () => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      // Why: the spec asserts on English strings; the host machine may run a
      // non-English system locale, which 'system' would follow.
      await store.getState().updateSettings({ uiLanguage: 'en' })
      store.getState().openSettingsPage()
    })

    const searchInput = quirkyPage.getByPlaceholder('Search settings')
    await expect(searchInput).toBeVisible()
    // Why: plain Settings open should land focus in search so typing starts immediately.
    await expect(searchInput).toBeFocused()
    await searchInput.fill('shortcuts')

    // The query matches the pane title, so the Shortcuts pane auto-activates.
    await expect(quirkyPage.getByRole('heading', { name: 'Shortcuts', exact: true })).toBeVisible()

    // Regression: a pane-title-only query used to blank the whole list (0/112).
    await expect(quirkyPage.getByText('Go to File', { exact: true })).toBeVisible()
    await expect(quirkyPage.getByText('No shortcuts match those filters.')).not.toBeVisible()

    // Regression: the pane's own search was dead while the global query was
    // active, because it intersected with an already-empty base list.
    const localSearch = quirkyPage.getByPlaceholder('Search command or keys')
    await localSearch.fill('go to')
    await expect(quirkyPage.getByText('Go to File', { exact: true })).toBeVisible()
    await expect(quirkyPage.getByText('Force Reload', { exact: true })).not.toBeVisible()

    // A row-matching global query still narrows the list as before.
    await localSearch.clear()
    await searchInput.fill('worktree')
    await expect(quirkyPage.getByText('Create worktree', { exact: true })).toBeVisible()
    await expect(quirkyPage.getByText('Go to File', { exact: true })).not.toBeVisible()
  })

  test('opens Plugins without claiming the chord from a text field', async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await quirkyPage.evaluate(async () => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      await store.getState().updateSettings({ uiLanguage: 'en' })
      store.getState().openSettingsPage()
    })

    const search = quirkyPage.getByPlaceholder('Search settings')
    await search.fill('shortcuts')
    const shortcuts = quirkyPage.getByRole('heading', { name: 'Shortcuts', exact: true })
    await expect(shortcuts).toBeVisible()
    await expect(search).toBeFocused()
    await pressShortcut(quirkyPage, 'X', { shift: true })
    await expect(shortcuts).toBeVisible()
    await expect(search).toHaveValue('shortcuts')

    await shortcuts.click()
    await expect(search).not.toBeFocused()
    await pressShortcut(quirkyPage, 'X', { shift: true })
    await expect(
      quirkyPage
        .locator('[data-settings-section="plugins"]')
        .getByRole('heading', { name: /^Plugins/ })
    ).toBeVisible()
    await expect(search).toHaveValue('')
  })
})
