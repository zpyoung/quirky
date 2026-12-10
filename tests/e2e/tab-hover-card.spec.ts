import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { startHiddenRendererFrameCapture } from './helpers/hidden-renderer-frame-capture'

const BUILD_TITLE = 'Build and test the hover cards for every type of workspace and terminal'
const REVIEW_TITLE = 'Review changes before merging the new appearance into the default branch'

test('clipped tab titles preview independently and fitting titles stay quiet', async ({
  electronApp,
  quirkyPage
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  await quirkyPage.evaluate(
    ([build, review]) => {
      const s = window.__store?.getState()
      const worktreeId = s?.activeWorktreeId
      if (!s || !worktreeId) {
        throw new Error('Missing workspace')
      }
      const first = s.tabsByWorktree[worktreeId]?.[0]
      if (!first) {
        throw new Error('Missing terminal tab')
      }
      s.setTabCustomTitle(first.id, build)
      const second = s.createTab(worktreeId)
      s.setTabCustomTitle(second.id, review)
      const third = s.createTab(worktreeId)
      s.setTabCustomTitle(third.id, 'Shell')
    },
    [BUILD_TITLE, REVIEW_TITLE] as const
  )
  const browserWindow = await electronApp.browserWindow(quirkyPage)
  await browserWindow.evaluate((window) => window.webContents.setBackgroundThrottling(false))
  await browserWindow.dispose()
  const stopCapture = await startHiddenRendererFrameCapture(quirkyPage)
  try {
    const first = quirkyPage.locator('[data-testid="sortable-tab"]').first()
    const second = quirkyPage.locator('[data-testid="sortable-tab"]').nth(1)
    const short = quirkyPage.locator('[data-testid="sortable-tab"]').nth(2)
    const firstBox = await first.boundingBox()
    const secondBox = await second.boundingBox()
    if (!firstBox || !secondBox) {
      throw new Error('Missing tab bounds')
    }
    const card = quirkyPage.locator('[data-tab-hover-card]')
    const cardTitle = card.locator('[data-tab-hover-card-title]')
    await expect(short.locator('.tab-label')).toHaveText('Shell')
    expect(
      await short.locator('.tab-label').evaluate((label) => label.scrollWidth)
    ).toBeLessThanOrEqual(await short.locator('.tab-label').evaluate((label) => label.clientWidth))
    expect((await short.boundingBox())?.width).toBeLessThan(firstBox.width)
    await short.hover()
    await quirkyPage.waitForTimeout(650)
    await expect(card).toHaveCount(0)

    const firstClose = first.locator('[data-tab-close-button]')
    await expect(firstClose).toHaveCSS('opacity', '0')

    // The left padding and icon used to sit outside the terminal title's trigger.
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height / 2)
    await expect(firstClose).toHaveCSS('opacity', '1')
    await expect(cardTitle).toHaveText(BUILD_TITLE)
    const program = card.locator('[data-tab-hover-card-program]')
    await expect(program.locator('[data-shell-icon]')).toHaveCount(1)
    await expect(program).toHaveText('Terminal')
    const titleBox = await cardTitle.boundingBox()
    const programBox = await program.boundingBox()
    expect(programBox?.y).toBeGreaterThan((titleBox?.y ?? 0) + (titleBox?.height ?? 0))
    await quirkyPage.mouse.move(secondBox.x + 3, secondBox.y + secondBox.height / 2)
    await expect(cardTitle).toHaveText(REVIEW_TITLE)

    // Leaving cancels a pending preview; time spent on other tabs does not count.
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height / 2)
    await quirkyPage.waitForTimeout(300)
    await quirkyPage.mouse.move(secondBox.x + 3, secondBox.y + secondBox.height / 2)
    await quirkyPage.waitForTimeout(300)
    await quirkyPage.mouse.move(secondBox.x + 3, secondBox.y + secondBox.height + 100)
    await quirkyPage.waitForTimeout(900)
    await expect(card).toHaveCount(0)

    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height / 2)
    await expect(cardTitle).toHaveText(BUILD_TITLE)

    // Re-entering the same tab also requires a fresh dwell.
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height + 100)
    await expect(card).toHaveCount(0)
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height / 2)
    await expect(cardTitle).toHaveText(BUILD_TITLE)

    await first.locator('[data-tab-close-button]').hover()
    await quirkyPage.waitForTimeout(100)
    await expect(cardTitle).toHaveText(BUILD_TITLE)
    await expect(card).toHaveCount(1)
    await expect(quirkyPage.locator('[data-tab-close-tooltip]')).toHaveCount(0)
    await quirkyPage.waitForTimeout(500)
    await expect(cardTitle).toHaveText(BUILD_TITLE)
    await expect(card).toHaveCount(1)
    await expect(quirkyPage.locator('[data-tab-close-tooltip]')).toHaveCount(0)
    await quirkyPage.mouse.move(secondBox.x + 3, secondBox.y + secondBox.height / 2)
    await expect(cardTitle).toHaveText(REVIEW_TITLE)

    await quirkyPage.emulateMedia({ reducedMotion: 'reduce' })
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height / 2)
    await expect(cardTitle).toHaveText(BUILD_TITLE)
    expect(await card.evaluate((element) => element.getAnimations().length)).toBe(0)
    await first.locator('[data-tab-close-button]').focus()
    await expect(quirkyPage.locator('[data-tab-close-tooltip]')).toHaveCount(0)
    await expect(card).toHaveCount(1)
    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height + 100)
    await expect(card).toHaveCount(0)
    await first.focus()
    await expect(cardTitle).toHaveText(BUILD_TITLE, { timeout: 150 })
    await expect(quirkyPage.locator('[data-tab-close-tooltip]')).toHaveCount(0)
    await first.press('Escape')
    await expect(card).toHaveCount(0)

    await first.click({ position: { x: 3, y: firstBox.height / 2 } })
    await expect(card).toHaveCount(0)

    await quirkyPage.mouse.move(firstBox.x + 3, firstBox.y + firstBox.height + 100)
    await quirkyPage.waitForTimeout(400)
    await quirkyPage.mouse.move(secondBox.x + 3, secondBox.y + secondBox.height / 2)
    await quirkyPage.waitForTimeout(200)
    await expect(card).toHaveCount(0)
    await expect(cardTitle).toHaveText(REVIEW_TITLE)

    await first.click({ button: 'right' })
    await expect(quirkyPage.getByRole('menuitem', { name: /^Change Title/ })).toBeVisible()
    await quirkyPage.keyboard.press('Escape')
    await expect(quirkyPage.getByRole('menu')).toHaveCount(0)
    const cdp = await quirkyPage.context().newCDPSession(quirkyPage)
    try {
      for (const theme of ['light', 'dark'] as const) {
        await quirkyPage.evaluate(
          (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value }),
          theme
        )
        await expect
          .poll(() =>
            quirkyPage.locator('html').evaluate((html) => html.classList.contains('dark'))
          )
          .toBe(theme === 'dark')
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        const screenshot = testInfo.outputPath('appearance-screenshots', `tabs-${theme}.png`)
        await mkdir(dirname(screenshot), { recursive: true })
        await writeFile(screenshot, Buffer.from(data, 'base64'))
        await testInfo.attach(`tabs-${theme}`, { path: screenshot, contentType: 'image/png' })
      }
    } finally {
      await cdp.detach()
    }
  } finally {
    await stopCapture()
  }
})
