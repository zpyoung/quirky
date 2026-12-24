// STA-8147 follow-up: the floating browser and a focused split browser each answer only the
// chrome chords pressed inside them.

import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  browserAddressBar,
  browserOverlay,
  createTerminalBrowserSplit,
  focusBrowserGroup,
  pressKeyInBrowserGuest,
  shortcutModifier
} from './helpers/browser-split-fixture'
import {
  guestLoadStarts,
  navigateGuest,
  recordGuestLoadStarts,
  waitForGuestIdle,
  waitForGuestUrl
} from './helpers/browser-split-guest-probes'
import { startBrowserSplitPageServer } from './helpers/browser-split-page-server'

// Why: mirrors FLOATING_TERMINAL_WORKTREE_ID in src/shared/constants.ts.
const FLOATING_WORKTREE_ID = 'global-floating-terminal'
const FLOATING_PANEL = '[data-floating-terminal-panel]'
const isMac = process.platform === 'darwin'
const backChord = isMac ? 'Meta+BracketLeft' : 'Alt+ArrowLeft'
const forwardChord = isMac ? 'Meta+BracketRight' : 'Alt+ArrowRight'

async function openFloatingBrowser(
  page: Page,
  url: string
): Promise<{ browserTabId: string; browserPageId: string }> {
  const floating = await page.evaluate(
    ({ worktreeId, initialUrl }) => {
      const store = window.__store
      if (!store) {
        throw new Error('Store unavailable')
      }
      const { settings } = store.getState()
      if (!settings) {
        throw new Error('Settings unavailable')
      }
      store.setState({ settings: { ...settings, floatingTerminalEnabled: true } })
      const state = store.getState()
      const tab = state.createBrowserTab(worktreeId, initialUrl, {
        activate: true,
        focusAddressBar: false,
        targetGroupId: state.ensureWorktreeRootGroup(worktreeId),
        browserRuntimeEnvironmentId: null
      })
      if (!tab.activePageId) {
        throw new Error('Floating browser page unavailable')
      }
      return { browserTabId: tab.id, browserPageId: tab.activePageId }
    },
    { worktreeId: FLOATING_WORKTREE_ID, initialUrl: url }
  )
  // Why: the toggle listener closes over floatingTerminalEnabled, so wait for the panel to mount.
  await expect(page.locator(FLOATING_PANEL)).toHaveCount(1)
  const openPanel = page.locator(`${FLOATING_PANEL}[aria-hidden="false"]`)
  if ((await openPanel.count()) === 0) {
    await page.evaluate(() => window.dispatchEvent(new Event('quirky-toggle-floating-terminal')))
  }
  await expect(
    openPanel.locator(`[data-browser-overlay-tab-id="${floating.browserTabId}"]`)
  ).toBeVisible()
  return floating
}

function findInput(page: Page, browserTabId: string) {
  return browserOverlay(page, browserTabId).getByPlaceholder('Find in page...')
}

// Why: the palette renders only while a tool is armed, so a hidden one means this pane is idle.
function annotationTools(page: Page, browserTabId: string) {
  return browserOverlay(page, browserTabId).getByRole('toolbar', {
    name: 'Browser annotation tools'
  })
}

// Why: a non-editable chrome target, so reload and grab are not skipped as text-field keys.
async function focusChrome(page: Page, browserTabId: string): Promise<void> {
  // Reload stays in the toolbar when narrow panes fold their element tools into the menu.
  const target = browserOverlay(page, browserTabId).getByRole('button', {
    name: 'Reload',
    exact: true
  })
  await expect(target).toBeEnabled()
  await target.focus()
  await expect(target).toBeFocused()
}

test.describe('floating browser shortcut scope', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
    await ensureTerminalVisible(quirkyPage)
  })

  test('chrome shortcuts act only in the pane that owns the key press', async ({ quirkyPage }) => {
    // the floating panel covers the split pane's lower half, where the palette sits by default
    await quirkyPage.evaluate(() =>
      localStorage.setItem('quirky.browser.annotate-palette-position', '{"x":1,"y":0}')
    )
    const server = await startBrowserSplitPageServer()
    try {
      const split = await createTerminalBrowserSplit(quirkyPage, server.pageUrl('split', 1))
      const floating = await openFloatingBrowser(quirkyPage, server.pageUrl('float', 1))
      await focusBrowserGroup(quirkyPage, split.browserGroupId)
      await waitForGuestUrl(quirkyPage, split.browserTabId, server.pageUrl('split', 1))
      await waitForGuestUrl(quirkyPage, floating.browserTabId, server.pageUrl('float', 1))
      await navigateGuest(quirkyPage, split.browserTabId, server.pageUrl('split', 2))
      await navigateGuest(quirkyPage, floating.browserTabId, server.pageUrl('float', 2))

      const cases = [
        {
          name: 'float',
          owner: floating.browserTabId,
          other: split.browserTabId,
          otherName: 'split'
        },
        {
          name: 'split',
          owner: split.browserTabId,
          other: floating.browserTabId,
          otherName: 'float'
        }
      ]
      for (const { name, owner, other, otherName } of cases) {
        await test.step(`keys pressed in the ${name} browser chrome`, async () => {
          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(backChord)
          await waitForGuestUrl(quirkyPage, owner, server.pageUrl(name, 1))
          await waitForGuestIdle(quirkyPage, other)
          await waitForGuestUrl(quirkyPage, other, server.pageUrl(otherName, 2))
          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(forwardChord)
          await waitForGuestUrl(quirkyPage, owner, server.pageUrl(name, 2))
          await waitForGuestUrl(quirkyPage, other, server.pageUrl(otherName, 2))

          await recordGuestLoadStarts(quirkyPage, [owner, other])
          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(`${shortcutModifier}+r`)
          await expect.poll(() => guestLoadStarts(quirkyPage, owner)).toBeGreaterThan(0)
          await waitForGuestIdle(quirkyPage, owner)
          expect(await guestLoadStarts(quirkyPage, other)).toBe(0)

          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(`${shortcutModifier}+f`)
          await expect(findInput(quirkyPage, owner)).toBeFocused()
          await expect(findInput(quirkyPage, other)).toBeHidden()
          await quirkyPage.keyboard.press('Escape')
          await expect(findInput(quirkyPage, owner)).toBeHidden()

          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(`${shortcutModifier}+l`)
          await expect(browserAddressBar(quirkyPage, owner)).toBeFocused()
          // Why: the bar re-takes focus for a few frames; a pointer press on the pane ends that.
          await browserAddressBar(quirkyPage, owner).click()

          await focusChrome(quirkyPage, owner)
          await quirkyPage.keyboard.press(`${shortcutModifier}+c`)
          const tools = annotationTools(quirkyPage, owner)
          await expect(tools.getByRole('button', { name: 'Grab', pressed: true })).toBeVisible()
          await expect(annotationTools(quirkyPage, other)).toBeHidden()
          await tools.getByRole('button', { name: 'Close annotation tools' }).click()
          await expect(tools).toBeHidden()
        })
      }

      await test.step('back pressed inside the floating page', async () => {
        await pressKeyInBrowserGuest(
          quirkyPage,
          floating.browserTabId,
          floating.browserPageId,
          isMac ? '[' : 'Left',
          [isMac ? 'meta' : 'alt']
        )
        await waitForGuestUrl(quirkyPage, floating.browserTabId, server.pageUrl('float', 1))
        await waitForGuestUrl(quirkyPage, split.browserTabId, server.pageUrl('split', 2))
      })
    } finally {
      await server.close()
    }
  })
})
