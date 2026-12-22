import type { Page } from '@stablyai/playwright-test'

/**
 * Makes a hidden window paint its frames. Until a sandboxed panel has painted once, Chromium gives
 * pointer input over it to the page around it.
 */
export async function paintHiddenWindow(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
  } finally {
    await cdp.detach()
  }
}
