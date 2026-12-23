import { expect, test } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { crashGuestRenderer } from './browser-guest-runtime-oracle'
import { observeBrowserLoadingSurface } from './browser-loading-surface-oracle'

test('browser host follows the theme before content and preserves the webpage canvas', async ({
  quirkyPage,
  electronApp
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  // Why: this one-time hint paints over the sampled pane, and the oracle's paused clock keeps it up.
  await expect(
    quirkyPage.getByRole('tooltip').filter({ hasText: 'Workspace board moved to the bottom bar' })
  ).toBeHidden({ timeout: 20_000 })
  const observations = await observeBrowserLoadingSurface(
    quirkyPage,
    (name) => testInfo.outputPath(name),
    async (id) => {
      await crashGuestRenderer(electronApp, id)
    }
  )
  expect(observations.filter((entry) => !entry.pass)).toEqual([])
})
