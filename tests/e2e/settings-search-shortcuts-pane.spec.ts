import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../src/cli/runtime/client'
import { getUserKeybindingsPath } from '../../src/main/keybindings/keybinding-file'
import { test, expect } from './helpers/quirky-app'
import { pressShortcut } from './helpers/shortcuts'
import { waitForSessionReady } from './helpers/store'

async function openSettingsInEnglish(page: Page): Promise<void> {
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    await store.getState().updateSettings({ uiLanguage: 'en' })
    store.getState().openSettingsPage()
  })
}

test.describe('Settings sidebar search on the Shortcuts pane', () => {
  test('pane-title-only query keeps rows visible and local search usable', async ({
    quirkyPage
  }) => {
    await openSettingsInEnglish(quirkyPage)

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
    await openSettingsInEnglish(quirkyPage)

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

test('finds individual Agent Approvals in Settings search', async ({ quirkyPage }) => {
  await openSettingsInEnglish(quirkyPage)
  const search = quirkyPage.getByRole('combobox', { name: 'Search settings' })
  const results = quirkyPage.getByRole('listbox', { name: 'Settings search results' })

  await search.fill('File overwrite or deletion')
  await results.getByRole('option', { name: /^File overwrite or deletion\b/ }).click()
  const policy = quirkyPage.getByRole('radiogroup', { name: 'File overwrite or deletion' })
  await expect(policy).toBeInViewport()
  await expect(policy.getByRole('radio', { name: 'Ask me' })).toBeVisible()

  await search.fill('Approvals')
  await results.getByRole('option', { name: /^Approvals\b/ }).click()
  await expect(
    quirkyPage.locator('#agent-approvals').getByText('Approvals', { exact: true })
  ).toBeInViewport()
})

test('flags a disk shortcut that loses to a main-process chord', async ({
  quirkyPage,
  electronApp
}) => {
  await openSettingsInEnglish(quirkyPage)
  const search = quirkyPage.getByRole('combobox', { name: 'Search settings' })
  await search.fill('shortcuts')
  await quirkyPage
    .getByRole('listbox', { name: 'Settings search results' })
    .getByRole('option', { name: /^Shortcuts\b/ })
    .first()
    .click()

  const section = quirkyPage.locator('section[data-settings-section="shortcuts"]')
  const row = section.locator('[data-settings-search-title="Split terminal right"]')
  const conflict = row.getByText(/conflicts with .*Worktree History Forward/)
  await expect(row).toBeVisible()
  await expect(conflict).not.toBeVisible()

  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const keybindings = getUserKeybindingsPath(home)
  await mkdir(path.dirname(keybindings), { recursive: true })
  await writeFile(
    keybindings,
    JSON.stringify({
      version: 1,
      keybindings: { 'terminal.splitRight': ['Mod+Alt+ArrowRight'] }
    })
  )
  await section.getByRole('button', { name: 'Open keybindings file menu' }).click()
  await quirkyPage.getByRole('menuitem', { name: 'Reload from Disk' }).click()
  await expect(conflict).toBeVisible()
})

test('keeps an agent setting change marked until its control is viewed', async ({
  quirkyPage,
  electronApp
}) => {
  await openSettingsInEnglish(quirkyPage)
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const client = new RuntimeClient(userData, 15_000, null, null)
  await client.call(
    'settings.update',
    { machineName: 'Agent updated this name' },
    {
      publicContract: true,
      caller: { role: 'brain' }
    }
  )

  const search = quirkyPage.getByRole('combobox', { name: 'Search settings' })
  await search.fill('Machine name')
  await quirkyPage
    .getByRole('listbox', { name: 'Settings search results' })
    .getByRole('option', { name: /^Machine name\b/ })
    .first()
    .click()

  const mark = quirkyPage.locator('[data-agent-changed-setting="machineName"]')
  await expect(mark).toBeVisible()
  const input = quirkyPage.getByRole('textbox', { name: /^Machine name\b/ }).first()
  await expect(input).toHaveValue('Agent updated this name')
  await input.focus()
  await expect(mark).not.toBeVisible()
})
