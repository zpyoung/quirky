import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady, waitForActiveWorktree, ensureTerminalVisible } from './helpers/store'
import { pressShortcut } from './helpers/shortcuts'

test('closing Worktrees widens the center without covering its tab strip', async ({
  quirkyPage: page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)

  const left = page.locator('[data-dock-slot="left-top"]')
  const center = page.locator('[data-dock-center]')
  const worktrees = page.locator('[data-rail-tool="worktrees"]')
  if (!(await left.isVisible())) {
    await worktrees.click()
  }
  await expect(left).toBeVisible()
  const widthBefore = await center.evaluate((node) => node.getBoundingClientRect().width)
  await pressShortcut(page, 'b')
  await expect(left).toHaveCount(0)
  await expect
    .poll(() => center.evaluate((node) => node.getBoundingClientRect().width))
    .toBeGreaterThan(widthBefore)
  await expect(worktrees).toBeVisible()

  const tab = center.locator('[data-tab-id]').first()
  await expect(tab).toBeVisible()
  expect(
    await tab.evaluate((node) => {
      const { left, top, width, height } = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(left + width / 2, top + height / 2))
    })
  ).toBe(true)
})
