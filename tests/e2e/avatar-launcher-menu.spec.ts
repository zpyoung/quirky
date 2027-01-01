import type { Page } from '@stablyai/playwright-test'
import {
  captureAvatarWorkspace,
  configureAvatarWorkspace,
  installAvatarProvider,
  test,
  workspaceLauncher
} from './helpers/avatar-workspace'
import { expect } from './helpers/quirky-app'

const WIDTHS = { regular: 1440, narrow: 640 } as const

async function openMenu(page: Page, item: string) {
  await expect(workspaceLauncher(page)).toHaveCount(1)
  await workspaceLauncher(page).click({ button: 'right' })
  const entry = page.getByRole('menuitem', { name: item, exact: true })
  await expect(entry).toBeVisible()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Workspace tools' })).toBeVisible()
  await page.getByRole('menu').evaluate(async (menu) => {
    await Promise.allSettled(menu.getAnimations().map((animation) => animation.finished))
  })
  return entry
}

async function showStatusBar(page: Page): Promise<void> {
  await page.evaluate(() => window.__store?.getState().setStatusBarVisible(true))
}

for (const theme of ['light', 'dark'] as const) {
  test(`the launcher's menu in both places (${theme})`, async ({
    quirkyPage: page,
    claudeStub
  }, testInfo) => {
    await installAvatarProvider(claudeStub)
    await configureAvatarWorkspace(page, claudeStub, { theme })
    await showStatusBar(page)
    for (const [width, pixels] of Object.entries(WIDTHS)) {
      await page.setViewportSize({ width: pixels, height: 1000 })
      await openMenu(page, 'Move to Status Bar')
      await captureAvatarWorkspace(page, testInfo, `avatar-launcher-${theme}-${width}-populated`)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
    await (await openMenu(page, 'Move to Status Bar')).click()
    await expect(page.getByTestId('avatar-status-segment')).toBeVisible()
    await openMenu(page, 'Move to Floating Button')
    await captureAvatarWorkspace(page, testInfo, `avatar-launcher-${theme}-narrow-long`)
  })
}

test('the keyboard moves the launcher to the status bar', async ({
  quirkyPage: page,
  claudeStub
}) => {
  await installAvatarProvider(claudeStub)
  await configureAvatarWorkspace(page, claudeStub)
  await showStatusBar(page)
  const entry = await openMenu(page, 'Move to Status Bar')
  await expect(async () => {
    await page.keyboard.press('ArrowDown')
    await expect(entry).toBeFocused({ timeout: 250 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('avatar-status-segment')).toBeVisible()
  await expect(workspaceLauncher(page)).toHaveCount(1)
})
