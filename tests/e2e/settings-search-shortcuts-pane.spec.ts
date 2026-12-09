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

    const results = quirkyPage.getByRole('listbox', { name: 'Settings search results' })
    await expect(results.getByRole('option', { name: /^Shortcuts\b/ }).first()).toBeVisible()
    const pane = quirkyPage.locator('section[data-settings-section="shortcuts"]')
    await expect(pane).not.toBeAttached()
    await searchInput.press('Enter')
    await expect(pane.getByRole('heading', { name: 'Shortcuts', exact: true })).toBeVisible()
    await expect(pane.getByText('Go to File', { exact: true })).toBeVisible()

    const localSearch = pane.getByPlaceholder('Search command or keys')
    await localSearch.fill('go to')
    await expect(pane.getByText('Go to File', { exact: true })).toBeVisible()
    await expect(pane.getByText('Force Reload', { exact: true })).not.toBeVisible()

    await localSearch.clear()
    await searchInput.fill('worktree')
    const create = results.getByRole('option', { name: /^Create worktree\b/ }).first()
    await expect(create).toBeVisible()
    await expect(pane.getByText('Go to File', { exact: true })).toBeVisible()
    await create.click()
    await expect(pane.getByText('Create worktree', { exact: true })).toBeVisible()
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
    await expect(quirkyPage.getByRole('listbox', { name: 'Settings search results' })).toBeVisible()
    await search.press('Enter')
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
