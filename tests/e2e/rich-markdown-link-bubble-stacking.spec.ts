/**
 * Reliability contract:
 * - Invariant: link actions remain visible and interactive when they cross the Explorer seam.
 * - Failure source: the in-editor bubble was clipped by overflow-hidden workbench ancestors.
 * - Oracle: a real Chromium hit test inside the bubble/Explorer overlap resolves to the bubble.
 * - Layer: Electron is required because DOM shims cannot model clipping or stacking contexts.
 * - Wait: visible editor, Explorer, link, and bubble locators; no timing sleeps.
 * - Artifacts: Playwright retains a trace and screenshot on failure.
 * - Maturity: experimental pending CI soak history.
 */

import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  cleanupMarkdownFixture,
  createMarkdownFixture,
  getActiveWorktreeContext,
  openMarkdownFixture,
  waitForRichMarkdownEditor
} from './helpers/markdown-ordered-list-exit'
import { openFileExplorer } from './helpers/file-explorer'

const LINK_HREF = 'https://example.com/a/very/long/path/that/makes/the-link-bubble-wide'
// the link starts near the right edge only while this line stays unwrapped
const MARKDOWN = `# Rich markdown link overlay repro

This one-line paragraph puts its link beside the Explorer: alpha beta gamma pi [hover this URL](${LINK_HREF}).
`

type OverlapHitTest = {
  bubbleRight: number
  explorerLeft: number
  overlapWidth: number
  topElementIsBubble: boolean
}

test.describe('Rich markdown link bubble stacking', () => {
  test('link actions stay above the right Explorer', async ({ quirkyPage }, testInfo) => {
    await quirkyPage.setViewportSize({ width: 1920, height: 1080 })
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)

    const context = await getActiveWorktreeContext(quirkyPage)
    let filePath: string | null = null

    try {
      filePath = await createMarkdownFixture(
        context,
        'link-bubble-stacking',
        testInfo.workerIndex,
        MARKDOWN
      )
      await openMarkdownFixture(quirkyPage, context, filePath)
      await waitForRichMarkdownEditor(quirkyPage)

      await openFileExplorer(quirkyPage)
      // the dock column owns the Explorer's width, so widen it the way a user does
      const resize = quirkyPage.getByRole('separator', {
        name: 'Resize right column',
        exact: true
      })
      const handle = await resize.boundingBox()
      const column = Number(await resize.getAttribute('aria-valuenow'))
      expect(handle).not.toBeNull()
      const handleY = handle!.y + handle!.height / 2
      const handleX = handle!.x + handle!.width / 2
      await quirkyPage.mouse.move(handleX, handleY)
      await quirkyPage.mouse.down()
      await quirkyPage.mouse.move(handleX - (780 - column), handleY, { steps: 8 })
      await quirkyPage.mouse.up()

      const explorer = quirkyPage.locator('[data-quirky-explorer-shell]')
      const link = quirkyPage.locator(`.rich-markdown-editor a[href="${LINK_HREF}"]`)
      await expect(explorer).toBeVisible()
      await expect(link).toBeVisible()

      // a plain click opens the URL, so link actions are reached by hovering
      await link.hover()

      const bubble = quirkyPage.locator('.rich-markdown-link-bubble')
      await expect(bubble).toBeVisible()
      await expect(bubble.locator('.rich-markdown-link-url')).toContainText('https://example.com')

      const overlap = await quirkyPage.evaluate((): OverlapHitTest => {
        const bubble = document.querySelector<HTMLElement>('.rich-markdown-link-bubble')
        const explorer = document.querySelector<HTMLElement>('[data-quirky-explorer-shell]')
        if (!bubble || !explorer) {
          throw new Error('Link bubble or Explorer was not rendered')
        }

        const bubbleRect = bubble.getBoundingClientRect()
        const explorerRect = explorer.getBoundingClientRect()
        const overlapLeft = Math.max(bubbleRect.left, explorerRect.left)
        const overlapRight = Math.min(bubbleRect.right, explorerRect.right)
        const overlapWidth = Math.max(0, overlapRight - overlapLeft)
        const probeX = overlapLeft + Math.min(4, overlapWidth / 2)
        const probeY = bubbleRect.top + bubbleRect.height / 2
        const topElement = document.elementFromPoint(probeX, probeY)

        return {
          bubbleRight: bubbleRect.right,
          explorerLeft: explorerRect.left,
          overlapWidth,
          topElementIsBubble: topElement !== null && bubble.contains(topElement)
        }
      })

      expect(overlap.bubbleRight).toBeGreaterThan(overlap.explorerLeft)
      expect(overlap.overlapWidth).toBeGreaterThan(8)
      expect(overlap.topElementIsBubble).toBe(true)

      // The Edit action exposes its label via aria-label (a shadcn Button +
      // Radix tooltip), not a title attribute, so match by accessible name.
      const editButton = bubble.getByRole('button', { name: 'Edit link' })
      const editButtonBounds = await editButton.boundingBox()
      const explorerBounds = await explorer.boundingBox()
      expect(editButtonBounds).not.toBeNull()
      expect(explorerBounds).not.toBeNull()
      expect(editButtonBounds!.x + editButtonBounds!.width).toBeGreaterThan(explorerBounds!.x)
      await editButton.click()
      const input = bubble.locator('input')
      await expect(input).toBeFocused()
      await input.fill(`https://example.com/${'long-url-segment/'.repeat(30)}`)
      await input.press('End')
      expect(await input.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
      await expect(input).toBeFocused()
      await expect(bubble).toBeVisible()
      await quirkyPage.keyboard.press('Escape')
      await expect(bubble).toHaveCount(0)

      // edit mode outlasts pointer leave, so only the outside press can close it
      await link.hover()
      await editButton.click()
      await expect(input).toBeFocused()
      await explorer.getByRole('button', { name: 'Search files', exact: true }).click()
      await expect(bubble).toHaveCount(0)

      await quirkyPage.getByRole('heading', { name: 'Rich markdown link overlay repro' }).click()
      await link.hover()
      await expect(bubble).toBeVisible()
      const originalEditorZoom = await quirkyPage.evaluate(() => {
        const store = window.__store
        if (!store) {
          throw new Error('window.__store is not available — is the app in dev mode?')
        }
        const zoom = store.getState().editorFontZoomLevel
        store.getState().setEditorFontZoomLevel(zoom + 1)
        return zoom
      })
      await expect(bubble).toHaveCount(0)
      await quirkyPage.evaluate((zoom) => {
        window.__store?.getState().setEditorFontZoomLevel(zoom)
      }, originalEditorZoom)

      await quirkyPage.getByRole('heading', { name: 'Rich markdown link overlay repro' }).click()
      await link.hover()
      await expect(bubble).toBeVisible()
      await quirkyPage.evaluate(() => {
        const store = window.__store
        if (!store) {
          throw new Error('window.__store is not available — is the app in dev mode?')
        }
        store.getState().setActiveView('settings')
      })
      await expect(bubble).toHaveCount(0)
    } finally {
      await cleanupMarkdownFixture(filePath)
    }
  })
})
