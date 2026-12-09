import type { Locator, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { openFileExplorer, openFileExplorerSearch } from './helpers/file-explorer'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

// Why: useRuntimeFileListForWorktree scopes listings/loading to a request key so a
// query change never shows the previous listing or a stale "no results" flash.
// Unit tests pin the intermediate hook renders; these specs pin the user-visible
// wiring (search field -> name rows / empty Files section) against regressions.
function rowByName(explorer: Locator, page: Page, name: string): Locator {
  return explorer
    .locator('[data-file-explorer-row]')
    .filter({ has: page.locator('[data-file-explorer-row-name]', { hasText: name }) })
}

function matchByName(explorer: Locator, name: string): Locator {
  return explorer.getByRole('option').filter({ hasText: name })
}

test('name filter narrows to the matching file', async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await openFileExplorer(quirkyPage)

  const explorer = quirkyPage.locator('[data-quirky-explorer-shell]')
  await expect(explorer).toBeVisible({ timeout: 10_000 })
  const input = await openFileExplorerSearch(quirkyPage)

  await input.fill('package.')
  await expect(matchByName(explorer, 'package.json').first()).toBeVisible({
    timeout: 10_000
  })
  // Why no absent-file assertion here: the seeded repo's contents decide what a
  // non-match is, and that made this spec fail on rows unrelated to the search.
  // True no-match behavior is pinned by the next spec.
  await expect(explorer.locator('[data-combined-search-empty="files"]')).toHaveCount(0)
})

test('name filter shows the empty message only for a true no-match', async ({ quirkyPage }) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await openFileExplorer(quirkyPage)

  const explorer = quirkyPage.locator('[data-quirky-explorer-shell]')
  await expect(explorer).toBeVisible({ timeout: 10_000 })
  const input = await openFileExplorerSearch(quirkyPage)

  await input.fill('zz-no-such-file-12345')
  await expect(explorer.locator('[data-combined-search-empty="files"]')).toBeVisible({
    timeout: 10_000
  })

  await input.fill('')
  await expect(rowByName(explorer, quirkyPage, 'README.md').first()).toBeVisible({
    timeout: 10_000
  })
})
