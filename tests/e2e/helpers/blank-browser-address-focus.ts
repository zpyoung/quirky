import { writeFile } from 'node:fs/promises'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { BROWSER_ADDRESS_BAR_MIN_INLINE_WIDTH } from '../../../src/renderer/src/components/browser-pane/assemble-chrome/browser-address-bar-expansion'
import { browserAddressBar, browserOverlay } from './browser-split-fixture'
import { expect } from './quirky-app'

export async function qualifyBlankBrowserAddressFocus(
  page: Page,
  fixtureUrl: string,
  testInfo: TestInfo
): Promise<void> {
  const historyUrl = new URL('/profile-refresh', fixtureUrl).href
  const workspaceId = await page.evaluate(() => {
    const state = window.__store?.getState()
    if (!state?.activeWorktreeId) {
      throw new Error('Local scratch worktree unavailable')
    }
    return state.createBrowserTab(state.activeWorktreeId, 'about:blank', {
      activate: true,
      browserRuntimeEnvironmentId: null,
      executionHostId: 'local'
    }).id
  })
  const browser = browserOverlay(page, workspaceId)
  await expect(browser).toHaveCSS('opacity', '1')
  const toolbar = browser.locator('[data-contextual-tour-target="browser-toolbar"]')
  const reload = toolbar.getByRole('button', { name: 'Reload', exact: true })
  const input = browserAddressBar(page, workspaceId)
  const form = toolbar.locator('form:has(> [data-quirky-browser-address-bar])')
  const suggestions = page.getByRole('listbox', { name: 'Suggestions', exact: true })
  const width = () => input.evaluate((node) => node.getBoundingClientRect().width)
  const overlayAttribute = 'data-quirky-browser-address-bar-overlay'
  const cdp = await page.context().newCDPSession(page)
  const screenshot = async (name: string) => {
    const clip = await toolbar.boundingBox()
    if (!clip) {
      throw new Error('Blank browser toolbar not visible for the renderer witness')
    }
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { ...clip, scale: 1 }
    })
    await writeFile(
      testInfo.outputPath(`blank-browser-address-${name}.png`),
      Buffer.from(data, 'base64')
    )
  }
  // Size the renderer, not the native window. Existing rails can vary the toolbar width.
  const fitNarrowViewport = () =>
    expect
      .poll(async () => {
        await page.evaluate(() => window.__store?.getState().setRightSidebarOpen(false))
        const { viewport, row } = await toolbar.evaluate((node) => ({
          viewport: window.innerWidth,
          row: Math.round(node.getBoundingClientRect().width)
        }))
        if (Math.abs(row - 260) > 5) {
          await page.setViewportSize({ width: viewport - row + 260, height: 800 })
        }
        return Math.abs(row - 260)
      })
      .toBeLessThanOrEqual(5)

  try {
    for (const mode of ['narrow', 'normal'] as const) {
      await (mode === 'narrow'
        ? fitNarrowViewport()
        : page.setViewportSize({ width: 1280, height: 800 }))

      // The real blank guest can auto-focus the address while it attaches. Settle on the reload
      // control first, then drive the pointer and Tab through the renderer's existing controls.
      await expect
        .poll(async () => {
          await reload.focus()
          return reload.evaluate((node) => node === document.activeElement)
        })
        .toBe(true)
      await expect(input).not.toBeFocused()
      await expect(input).toHaveValue('')
      await expect(form).not.toHaveAttribute(overlayAttribute, 'true')
      if (mode === 'narrow') {
        await expect.poll(width).toBeLessThan(40)
        await screenshot('narrow-resting')
      } else {
        await expect.poll(width).toBeGreaterThan(BROWSER_ADDRESS_BAR_MIN_INLINE_WIDTH)
      }
      const restingWidth = await width()
      const expectInline = async () => {
        await expect(form).not.toHaveAttribute(overlayAttribute, 'true')
        await (mode === 'narrow'
          ? expect.poll(width).toBeCloseTo(restingWidth, 0)
          : expect.poll(width).toBeGreaterThan(BROWSER_ADDRESS_BAR_MIN_INLINE_WIDTH))
      }
      const expectControlsOpenListbox = async () => {
        await expect(input).toHaveAttribute('aria-expanded', 'true')
        const listboxId = await suggestions.getAttribute('id')
        expect(listboxId).toBeTruthy()
        await expect(input).toHaveAttribute('aria-controls', listboxId ?? '')
        const sameIdCount = await page.evaluate(
          (id) => document.querySelectorAll(`[id="${CSS.escape(id)}"]`).length,
          listboxId ?? ''
        )
        expect(sameIdCount).toBe(1)
      }
      const expectNoControlledListbox = async () => {
        await expect(input).toHaveAttribute('aria-expanded', 'false')
        await expect.poll(() => input.getAttribute('aria-controls')).toBeNull()
      }
      const expectEmptyFocused = async () => {
        await expect(input).toBeFocused()
        await expect(input).toHaveValue('')
        await expect(input).toHaveAttribute('aria-expanded', 'false')
        await expect(suggestions).toBeHidden()
        await expectNoControlledListbox()
        if (mode === 'narrow') {
          await expect(form).toHaveAttribute(overlayAttribute, 'true')
          await expect.poll(width).toBeGreaterThan(BROWSER_ADDRESS_BAR_MIN_INLINE_WIDTH / 2)
        } else {
          await expectInline()
        }
      }

      await form.click({ position: { x: 5, y: 12 } })
      await expectEmptyFocused()
      await screenshot(`${mode}-pointer`)
      await page.keyboard.press('Escape')
      await expectInline()
      await expect(input).toHaveValue('')

      await reload.focus()
      await expect(reload).toBeFocused()
      await page.keyboard.press('Tab')
      await expectEmptyFocused()
      await screenshot(`${mode}-keyboard`)
      await page.keyboard.press('Shift+Tab')
      await expect(reload).toBeFocused()
      await expectInline()

      await page.keyboard.press('Tab')
      const query = 'profile-refresh'
      await page.keyboard.insertText(query)
      await expect(input).toHaveValue(query)
      await expect(suggestions).toBeVisible()
      await expect(suggestions.getByText(historyUrl, { exact: true })).toBeVisible()
      await expectControlsOpenListbox()
      await page.keyboard.press('ArrowDown')
      await expect(input).toHaveValue(historyUrl)
      await expectControlsOpenListbox()
      await page.keyboard.press('Escape')
      await expect(input).toHaveValue(query)
      await expect(suggestions).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(input).toHaveValue(query)
      await expect(input).toBeFocused()
      await expect(suggestions).toBeHidden()
      await expectNoControlledListbox()
      await expectInline()

      await page.keyboard.press('Shift+Tab')
      await expect(reload).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(suggestions).toBeVisible()
      await page.keyboard.press('ArrowDown')
      await expect(input).toHaveValue(historyUrl)
      await page.keyboard.press('Shift+Tab')
      await expect(reload).toBeFocused()
      await expect(suggestions).toBeHidden()
      await expect(input).toHaveValue(query)
      await expectInline()
      await screenshot(`${mode}-blurred-draft`)

      // Restore just the scratch draft before exercising the other size on the same tab.
      await page.keyboard.press('Tab')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await expect(input).toHaveValue('')
      await reload.focus()
    }
  } finally {
    await cdp.detach()
  }
}
